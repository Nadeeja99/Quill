"""Print the OpenAPI schema as JSON. Used to generate the TypeScript types in
packages/shared: `uv run python -m quill_api.export_openapi > openapi.json`."""

import json
import sys

from quill_api.config import Settings
from quill_api.main import create_app


def main() -> None:
    # Defaults only: the schema must not depend on the local .env.
    app = create_app(Settings(_env_file=None))
    json.dump(app.openapi(), sys.stdout, indent=2, sort_keys=True)
    sys.stdout.write("\n")


if __name__ == "__main__":
    main()
