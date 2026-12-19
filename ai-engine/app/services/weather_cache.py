"""Process-local bounded LRU cache of validated provider snapshots, not summaries."""

from collections import OrderedDict
from dataclasses import dataclass
from datetime import datetime

from app.core.weather_errors import WeatherErrorCode
from app.schemas.weather import ProviderWeather
from app.utils.clock import Clock

type CacheKey = tuple[str, float, float, int, str]


@dataclass(frozen=True)
class CacheEntry:
    snapshot: ProviderWeather
    fetched_at: datetime
    inserted_at: float
    is_synthetic: bool = False
    current_fetched_at: datetime | None = None
    current_inserted_at: float | None = None
    refresh_attempted_at: float | None = None
    refresh_error: WeatherErrorCode | None = None


class WeatherCache:
    def __init__(self, clock: Clock, max_entries: int, max_age: int) -> None:
        self.clock = clock
        self.max_entries = max_entries
        self.max_age = max_age
        self.entries: OrderedDict[CacheKey, CacheEntry] = OrderedDict()

    def get(self, key: CacheKey) -> CacheEntry | None:
        entry = self.entries.get(key)
        if entry is None:
            return None
        if self.clock.monotonic() - entry.inserted_at > self.max_age:
            del self.entries[key]
            return None
        self.entries.move_to_end(key)
        return entry

    def put(
        self,
        key: CacheKey,
        snapshot: ProviderWeather,
        is_synthetic: bool = False,
    ) -> CacheEntry:
        entry = CacheEntry(snapshot, self.clock.now(), self.clock.monotonic(), is_synthetic)
        return self.store(key, entry)

    def store(self, key: CacheKey, entry: CacheEntry) -> CacheEntry:
        """Retain component ages when replacing current data or recording failures."""
        # Expiration also frees entries that have not been read recently.
        for old_key in list(self.entries):
            old = self.entries[old_key]
            if self.clock.monotonic() - old.inserted_at > self.max_age:
                del self.entries[old_key]
        self.entries[key] = entry
        self.entries.move_to_end(key)
        while len(self.entries) > self.max_entries:
            self.entries.popitem(last=False)
        return entry
