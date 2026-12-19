"""Deterministic explanations built exclusively from calculated values."""

from app.schemas.resources import RiskLevel
from app.schemas.risk import RiskFactor

ACTIONS = {
    RiskLevel.LOW: "Normal monitoring",
    RiskLevel.MODERATE: "Prepare resources",
    RiskLevel.HIGH: "Prioritized NGO review",
    RiskLevel.CRITICAL: "Immediate NGO review",
}


def assessment_explanation(
    name: str,
    score: float | None,
    level: RiskLevel | None,
    factors: list[RiskFactor],
    *,
    stale: bool,
    synthetic: bool,
    empty: bool,
    inactive: bool,
) -> str:
    if score is None or level is None:
        text = (
            f"{name}: assessment incomplete; no final score or classification. "
            "Manual NGO review required."
        )
    else:
        contributions = (
            "; ".join(
                f"{factor.component} contributes {factor.weighted_contribution:.2f} points"
                for factor in factors
            )
            or "all weighted contributions are zero"
        )
        text = (
            f"{name}: {level.name} priority ({score:.2f}/100); {contributions}. {ACTIONS[level]}."
        )
    if stale:
        text += " Provisional: stale weather requires manual NGO review."
    if synthetic:
        text += " Synthetic demonstration only; not a live assessment or operational ranking."
    if empty:
        text += (
            " Empty shelter: confirm occupancy and resource needs before any distribution decision."
        )
    if inactive:
        text += " Inactive shelter: excluded from actionable rankings."
    return text
