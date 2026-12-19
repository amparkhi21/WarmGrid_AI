"""Consistent errors that never return exception messages or validation inputs."""

from fastapi import Request
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException
from starlette.responses import JSONResponse
from starlette.types import Scope

from app.core.allocation_errors import AllocationInputError
from app.core.bedrock_config import AIInputError, GenerationError
from app.core.demand_errors import DemandInputError
from app.core.logging import get_logger
from app.core.reallocation_errors import ReallocationInputError
from app.core.simulation_errors import SimulationInputError
from app.core.weather_errors import WeatherError
from app.schemas.common import ErrorDetail, Failure


def error_response(scope: Scope, status: int, code: str, message: str) -> JSONResponse:
    request_id = str(scope.get("state", {}).get("request_id", "unavailable"))
    payload = Failure(message=message, error=ErrorDetail(code=code, request_id=request_id))
    return JSONResponse(
        status_code=status,
        content=payload.model_dump(mode="json"),
        headers={"X-Request-ID": request_id, "Cache-Control": "no-store"},
    )


async def http_error_handler(request: Request, error: HTTPException) -> JSONResponse:
    codes = {
        400: ("INVALID_REQUEST", "Invalid request"),
        404: ("NOT_FOUND", "Endpoint not found"),
        405: ("METHOD_NOT_ALLOWED", "Method not allowed"),
        503: ("NOT_READY", "Service foundation is not ready"),
    }
    code, message = codes.get(error.status_code, ("HTTP_ERROR", "Request could not be completed"))
    response = error_response(request.scope, error.status_code, code, message)
    if error.status_code == 405 and error.headers and "Allow" in error.headers:
        response.headers["Allow"] = error.headers["Allow"]
    return response


async def validation_error_handler(request: Request, error: RequestValidationError) -> JSONResponse:
    malformed = any(issue.get("type") == "json_invalid" for issue in error.errors())
    return error_response(
        request.scope,
        400 if malformed else 422,
        "INVALID_JSON" if malformed else "VALIDATION_ERROR",
        "Invalid JSON request body" if malformed else "Request validation failed",
    )


def internal_error_response(scope: Scope) -> JSONResponse:
    get_logger().error(
        "request_failed",
        extra={
            "request_id": scope.get("state", {}).get("request_id", "unavailable"),
            "code": "INTERNAL_SERVER_ERROR",
        },
    )
    return error_response(scope, 500, "INTERNAL_SERVER_ERROR", "An unexpected error occurred")


async def weather_error_handler(request: Request, error: WeatherError) -> JSONResponse:
    return error_response(request.scope, error.status, error.code, error.message)


async def demand_error_handler(request: Request, error: DemandInputError) -> JSONResponse:
    return error_response(
        request.scope, 422, "INVALID_DEMAND_INPUT", "Invalid planning timestamp or horizon"
    )


async def allocation_error_handler(request: Request, error: AllocationInputError) -> JSONResponse:
    return error_response(
        request.scope,
        422,
        "INVALID_ALLOCATION_INPUT",
        "Allocation request exceeds configured limits",
    )


async def simulation_error_handler(request: Request, error: SimulationInputError) -> JSONResponse:
    return error_response(
        request.scope,
        422,
        "INVALID_SIMULATION_INPUT",
        "Invalid hypothetical scenario or configured computational limit exceeded",
    )


async def reallocation_error_handler(
    request: Request, error: ReallocationInputError
) -> JSONResponse:
    return error_response(
        request.scope,
        422,
        "INVALID_REALLOCATION_INPUT",
        "Reallocation request exceeds configured computational limits",
    )


async def ai_input_error_handler(request: Request, error: AIInputError) -> JSONResponse:
    return error_response(request.scope, 422, "INVALID_AI_CONTEXT", "Invalid authorized AI context")


async def generation_error_handler(request: Request, error: GenerationError) -> JSONResponse:
    return error_response(
        request.scope, 503, "AI_GENERATION_UNAVAILABLE", "AI generation is unavailable"
    )
