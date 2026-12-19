"""Offline policy and safe failures shared by explanation providers."""

from typing import Literal

Language = Literal["en", "hi", "hinglish"]
Feature = Literal[
    "risk", "demand", "allocation", "simulation", "reallocation", "action-plan", "assistant"
]
FEATURES: tuple[Feature, ...] = (
    "risk",
    "demand",
    "allocation",
    "simulation",
    "reallocation",
    "action-plan",
    "assistant",
)


class AIInputError(Exception):
    """Invalid authorized context or configured input bound."""


class GenerationError(Exception):
    """Only this controlled code, never the provider exception, reaches a response."""

    def __init__(self, code: str) -> None:
        self.code = code
        super().__init__(code)
