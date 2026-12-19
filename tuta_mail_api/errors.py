from typing import Any, ClassVar, Literal, Union

from pydantic import BaseModel, ConfigDict, Field, create_model


class ApiError(Exception):
    status_code: ClassVar[int] = 500
    tag: ClassVar[str] = "Internal"

    def __init__(self, message: str):
        super().__init__(message)
        self.message = message


class InvalidInputError(ApiError):
    status_code = 400
    tag = "InvalidInput"


class UnauthorizedError(ApiError):
    status_code = 401
    tag = "Unauthorized"


class NotFoundError(ApiError):
    status_code = 404
    tag = "NotFound"


class PayloadTooLargeError(ApiError):
    status_code = 413
    tag = "PayloadTooLarge"


class RateLimitedError(ApiError):
    status_code = 429
    tag = "RateLimited"


class UpstreamClientOutdatedError(ApiError):
    status_code = 502
    tag = "UpstreamClientOutdated"


class UpstreamUnavailableError(ApiError):
    status_code = 502
    tag = "UpstreamUnavailable"


class SessionCooldownError(ApiError):
    status_code = 503
    tag = "SessionCooldown"


class InternalError(ApiError):
    status_code = 500
    tag = "Internal"


ERROR_TYPES: tuple[type[ApiError], ...] = (
    InvalidInputError,
    UnauthorizedError,
    NotFoundError,
    PayloadTooLargeError,
    RateLimitedError,
    UpstreamClientOutdatedError,
    UpstreamUnavailableError,
    SessionCooldownError,
    InternalError,
)


def upstream_status(error: BaseException) -> int | None:
    status = getattr(error, "status_code", None)
    if isinstance(error, ApiError) or not isinstance(status, int):
        return None
    return status


class ErrorResponse(BaseModel):
    model_config = ConfigDict(populate_by_name=True, serialize_by_alias=True)

    tag: str = Field(alias="_tag")
    message: str


_RESPONSE_MODELS: dict[str, type[ErrorResponse]] = {
    cls.tag: create_model(
        f"{cls.tag}Error",
        __base__=ErrorResponse,
        tag=(Literal[cls.tag], Field(alias="_tag")),
    )
    for cls in ERROR_TYPES
}


def error_responses(*statuses: int) -> dict[int | str, dict[str, Any]]:
    responses: dict[int | str, dict[str, Any]] = {}
    for status in statuses:
        types = [cls for cls in ERROR_TYPES if cls.status_code == status]
        if not types:
            raise ValueError(f"No ApiError declares status {status}")
        models = [_RESPONSE_MODELS[cls.tag] for cls in types]
        model = models[0] if len(models) == 1 else Union[tuple(models)]  # noqa: UP007
        responses[status] = {"model": model, "description": " or ".join(cls.tag for cls in types)}
    return responses
