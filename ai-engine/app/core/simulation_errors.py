"""Safe API error and internal typed scenario rejection."""

from __future__ import annotations

from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from app.schemas.simulation import ScenarioIssue


class SimulationInputError(Exception):
    pass


class ScenarioRejected(Exception):
    def __init__(self, issues: list[ScenarioIssue]) -> None:
        self.issues = issues
        super().__init__("Hypothetical scenario rejected")
