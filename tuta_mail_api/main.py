import logging

import uvicorn

from .app import create_app
from .config import ConfigError, load_settings


def main() -> None:
    logging.basicConfig(level=logging.INFO)
    # tuta logs account addresses and mail ids at INFO.
    logging.getLogger("tuta").setLevel(logging.WARNING)
    try:
        settings = load_settings()
    except ConfigError as error:
        raise SystemExit(str(error)) from error
    uvicorn.run(create_app(settings), host="0.0.0.0", port=settings.port, access_log=False)


if __name__ == "__main__":
    main()
