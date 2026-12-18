"""Backend-compatible envelopes and shared transport primitives."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, StrictInt, StringConstraints
from pydantic.alias_generators import to_camel

MAX_SAFE_INTEGER = 9_007_199_254_740_991
Identifier = Annotated[str, StringConstraints(strict=True, pattern=r"^[A-Za-z0-9_-]{1,128}$")]
Quantity = Annotated[StrictInt, Field(ge=0, le=MAX_SAFE_INTEGER)]
PositiveQuantity = Annotated[StrictInt, Field(ge=1, le=MAX_SAFE_INTEGER)]
Latitude = Annotated[float, Field(strict=True, ge=-90, le=90, allow_inf_nan=False)]
Longitude = Annotated[float, Field(strict=True, ge=-180, le=180, allow_inf_nan=False)]
Name = Annotated[
    str, StringConstraints(strict=True, strip_whitespace=True, min_length=1, max_length=200)
]


class ContractModel(BaseModel):
    model_config = ConfigDict(
        alias_generator=to_camel,
        populate_by_name=True,
        serialize_by_alias=True,
        extra="forbid",
        hide_input_in_errors=True,
        allow_inf_nan=False,
    )


class Success[T](ContractModel):
    success: Literal[True] = True
    message: str
    data: T


class ErrorDetail(ContractModel):
    code: str
    request_id: str


class Failure(ContractModel):
    success: Literal[False] = False
    message: str
    error: ErrorDetail
