"""Record the tested existing environment without changing installed packages."""

import sys
from importlib.metadata import distributions, version
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
RUNTIME = ("fastapi", "uvicorn", "pydantic", "pydantic-settings", "httpx", "numpy", "boto3")
DEVELOPMENT = ("pytest", "pytest-asyncio", "pytest-cov", "ruff", "mypy", "httpx2")


def main() -> None:
    if Path(sys.prefix).resolve() != (ROOT / ".venv").resolve():
        raise SystemExit("Use ai-engine/.venv; global environments must not be recorded")
    runtime = "# Tested direct runtime dependencies; full snapshot: requirements.lock\n"
    runtime += "".join(f"{name}=={version(name)}\n" for name in RUNTIME)
    dev = "-r requirements.txt\n" + "".join(f"{name}=={version(name)}\n" for name in DEVELOPMENT)
    packages = {
        package.metadata["Name"]: package.version
        for package in distributions()
        if package.metadata["Name"].lower() != "pip"
    }
    lock = "# Tested Python 3.13 Windows environment, including development/transitive packages\n"
    lock += "".join(f"{name}=={packages[name]}\n" for name in sorted(packages, key=str.lower))
    for name, content in (
        ("requirements.txt", runtime),
        ("requirements-dev.txt", dev),
        ("requirements.lock", lock),
    ):
        (ROOT / name).write_text(content, encoding="utf-8")
    print(f"Recorded {len(RUNTIME)} runtime, {len(DEVELOPMENT)} development dependencies")
    print(f"Full lock: {len(packages)} packages; Python {sys.version.split()[0]}")


if __name__ == "__main__":
    main()
