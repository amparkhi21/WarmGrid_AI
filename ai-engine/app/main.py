"""Application factory and offline-only HTTP foundation."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

import httpx
from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException

from app.algorithms.reallocation import ReallocationPolicies
from app.algorithms.simulation import SimulationPolicies
from app.api.routes.allocation import router as allocation_router
from app.api.routes.demand import router as demand_router
from app.api.routes.generative_ai import router as generative_ai_router
from app.api.routes.health import router
from app.api.routes.reallocation import router as reallocation_router
from app.api.routes.risk import router as risk_router
from app.api.routes.simulation import router as simulation_router
from app.api.routes.weather import router as weather_router
from app.core.ai_middleware import AIRequestSizeMiddleware
from app.core.allocation_errors import AllocationInputError
from app.core.bedrock_config import AIInputError, GenerationError
from app.core.config import Settings, load_settings
from app.core.demand_errors import DemandInputError
from app.core.exceptions import (
    ai_input_error_handler,
    allocation_error_handler,
    demand_error_handler,
    generation_error_handler,
    http_error_handler,
    reallocation_error_handler,
    simulation_error_handler,
    validation_error_handler,
    weather_error_handler,
)
from app.core.logging import configure_logging
from app.core.middleware import (
    ErrorBoundaryMiddleware,
    RequestContextMiddleware,
    SafeCORSMiddleware,
)
from app.core.reallocation_errors import ReallocationInputError
from app.core.simulation_errors import SimulationInputError
from app.core.weather_errors import WeatherError
from app.integrations.bedrock import GenerationProvider
from app.integrations.open_meteo import OpenMeteoClient
from app.schemas.common import Failure
from app.services.allocation_service import AllocationService
from app.services.demand_service import DemandService
from app.services.generative_ai_service import GenerativeAIService
from app.services.reallocation_service import ReallocationService
from app.services.risk_service import RiskService
from app.services.simulation_service import SimulationService
from app.services.weather_service import WeatherService
from app.utils.clock import Clock, SystemClock


def create_app(
    settings: Settings | None = None,
    *,
    weather_transport: httpx.AsyncBaseTransport | None = None,
    weather_clock: Clock | None = None,
    generative_provider: GenerationProvider | None = None,
) -> FastAPI:
    config = settings if settings is not None else load_settings()
    clock = weather_clock or SystemClock()

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        logger = configure_logging(config.log_level)
        client: httpx.AsyncClient | None = None
        if config.weather_enabled:
            # Constructing a client does no network I/O. Close tasks before its connection pool.
            client = httpx.AsyncClient(
                timeout=config.weather_timeout_seconds,
                trust_env=False,
                follow_redirects=False,
                transport=weather_transport,
                limits=httpx.Limits(
                    max_connections=config.weather_batch_concurrency,
                    max_keepalive_connections=config.weather_batch_concurrency,
                ),
            )
        service = WeatherService(
            config,
            OpenMeteoClient(
                client,
                config,
                clock=clock,
                synthetic_fixture=weather_transport is not None,
            )
            if client
            else None,
            clock=clock,
        )
        application.state.weather_service = service
        application.state.risk_service = RiskService(
            service,
            config.risk_config,
            concurrency=config.risk_batch_concurrency,
            clock=clock,
        )
        application.state.demand_service = DemandService(
            application.state.risk_service,
            config.demand_config,
            clock=clock,
        )
        application.state.allocation_service = AllocationService(
            application.state.demand_service, config.allocation_config, clock=clock
        )
        application.state.simulation_service = SimulationService(
            service,
            SimulationPolicies(
                config.simulation_config,
                config.risk_config,
                config.demand_config,
                config.allocation_config,
            ),
            clock=clock,
        )
        application.state.ready = True
        application.state.reallocation_service = ReallocationService(
            service,
            ReallocationPolicies(
                config.reallocation_config, config.risk_config, config.demand_config
            ),
            clock=clock,
        )
        application.state.generative_ai_service = GenerativeAIService(
            config, generative_provider, clock=clock
        )
        logger.info("application_started")
        try:
            yield
        finally:
            application.state.ready = False
            await application.state.generative_ai_service.close()
            await service.close()
            if client is not None:
                await client.aclose()
            application.state.weather_service = None
            application.state.risk_service = None
            application.state.demand_service = None
            application.state.allocation_service = None
            application.state.simulation_service = None
            application.state.reallocation_service = None
            application.state.generative_ai_service = None
            logger.info("application_stopped")

    local_docs = config.app_env in {"development", "test"}
    application = FastAPI(
        title=config.app_name,
        version=config.app_version,
        description=(
            "Stateless weather intelligence and recommendation-service foundation. "
            "Explainable prototype winter risk and resource demand planning. "
            "Deterministic advisory resource allocation; no stock mutations."
            " Immutable What-If planning and scenario comparison."
            " Advisory whole-bundle delivery reallocation; no execution permission."
            " Grounded multilingual explanations with lazy Bedrock and deterministic fallback."
        ),
        docs_url="/docs" if local_docs else None,
        redoc_url="/redoc" if local_docs else None,
        openapi_url="/openapi.json" if local_docs else None,
        lifespan=lifespan,
        responses={code: {"model": Failure} for code in (400, 404, 405, 422, 500)},
    )
    application.state.settings = config
    application.state.ready = False
    application.state.weather_service = None
    application.state.risk_service = None
    application.state.demand_service = None
    application.state.allocation_service = None
    application.state.simulation_service = None
    application.state.reallocation_service = None
    application.state.generative_ai_service = None
    application.add_exception_handler(HTTPException, http_error_handler)  # type: ignore[arg-type]
    application.add_exception_handler(RequestValidationError, validation_error_handler)  # type: ignore[arg-type]
    application.add_exception_handler(WeatherError, weather_error_handler)  # type: ignore[arg-type]
    application.add_exception_handler(DemandInputError, demand_error_handler)  # type: ignore[arg-type]
    application.add_exception_handler(AllocationInputError, allocation_error_handler)  # type: ignore[arg-type]
    application.add_exception_handler(SimulationInputError, simulation_error_handler)  # type: ignore[arg-type]
    application.add_exception_handler(ReallocationInputError, reallocation_error_handler)  # type: ignore[arg-type]
    application.add_exception_handler(AIInputError, ai_input_error_handler)  # type: ignore[arg-type]
    application.add_exception_handler(GenerationError, generation_error_handler)  # type: ignore[arg-type]
    application.add_middleware(AIRequestSizeMiddleware, max_bytes=config.ai_max_request_bytes)
    application.add_middleware(ErrorBoundaryMiddleware)
    application.add_middleware(
        SafeCORSMiddleware,
        allow_origins=config.cors_origins,
        allow_methods=["GET", "POST"],
        allow_headers=["Content-Type", "Authorization", "X-Request-ID"],
        expose_headers=["X-Request-ID"],
        allow_credentials=False,
        max_age=600,
    )
    application.add_middleware(RequestContextMiddleware)
    application.include_router(router)
    application.include_router(weather_router)
    application.include_router(risk_router)
    application.include_router(demand_router)
    application.include_router(allocation_router)
    application.include_router(simulation_router)
    application.include_router(reallocation_router)
    application.include_router(generative_ai_router)
    return application


app = create_app()
