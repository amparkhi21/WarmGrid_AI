"""Application factory and offline-only HTTP foundation."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from starlette.exceptions import HTTPException

from app.api.routes.health import router
from app.core.config import Settings, load_settings
from app.core.exceptions import http_error_handler, validation_error_handler
from app.core.logging import configure_logging
from app.core.middleware import (
    ErrorBoundaryMiddleware,
    RequestContextMiddleware,
    SafeCORSMiddleware,
)
from app.schemas.common import Failure


def create_app(settings: Settings | None = None) -> FastAPI:
    config = settings if settings is not None else load_settings()

    @asynccontextmanager
    async def lifespan(application: FastAPI) -> AsyncIterator[None]:
        logger = configure_logging(config.log_level)
        application.state.ready = True
        logger.info("application_started")
        try:
            yield
        finally:
            application.state.ready = False
            logger.info("application_stopped")

    local_docs = config.app_env in {"development", "test"}
    application = FastAPI(
        title=config.app_name,
        version=config.app_version,
        description=(
            "Stateless recommendation-service foundation. AI algorithms are not implemented."
        ),
        docs_url="/docs" if local_docs else None,
        redoc_url="/redoc" if local_docs else None,
        openapi_url="/openapi.json" if local_docs else None,
        lifespan=lifespan,
        responses={code: {"model": Failure} for code in (400, 404, 405, 422, 500)},
    )
    application.state.settings = config
    application.state.ready = False
    application.add_exception_handler(HTTPException, http_error_handler)  # type: ignore[arg-type]
    application.add_exception_handler(RequestValidationError, validation_error_handler)  # type: ignore[arg-type]
    application.add_middleware(ErrorBoundaryMiddleware)
    application.add_middleware(
        SafeCORSMiddleware,
        allow_origins=config.cors_origins,
        allow_methods=["GET"],
        allow_headers=["Content-Type", "Authorization", "X-Request-ID"],
        expose_headers=["X-Request-ID"],
        allow_credentials=False,
        max_age=600,
    )
    application.add_middleware(RequestContextMiddleware)
    application.include_router(router)
    return application


app = create_app()
