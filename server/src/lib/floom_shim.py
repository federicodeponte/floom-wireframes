"""
floom.py - floom-docker SDK compatibility shim.

Lets old floom cloud apps run unchanged on floom-docker. This file is copied
into every python app's code dir at build time by the platform (see
server/src/services/docker.ts). User code that does

    from floom import app, context

picks up this shim. Apps that don't import floom are unaffected.

The shim intentionally has no runtime dependencies beyond the stdlib. pandas
is imported lazily inside save_dataframe only if the user calls it.
"""

import base64
import os


# ---------- collected outputs (side channel for save_artifact, etc.) ----------
_COLLECTED_OUTPUTS: dict = {}


def _get_collected_outputs() -> dict:
    """Return a copy of the outputs collected so far. Called by the entrypoint."""
    return dict(_COLLECTED_OUTPUTS)


def _reset_collected_outputs() -> None:
    """Clear collected outputs. Useful between runs in long-lived processes."""
    _COLLECTED_OUTPUTS.clear()


# ---------- app.action decorator ----------
class _App:
    """
    Compatibility facade for the old `from floom import app` pattern.

        @app.action
        def run(...): ...

    is equivalent to just defining a top-level function in floom-docker. The
    decorator is a no-op: it returns the function unchanged and lets the
    floom-docker entrypoint find it via getattr on the user module.
    """

    def action(self, fn):
        # Mark as an action so the entrypoint (or tooling) can discover it.
        try:
            setattr(fn, "_floom_action", True)
        except (AttributeError, TypeError):
            # Some callables (e.g. builtins) reject attribute writes. Not fatal.
            pass
        return fn


app = _App()


# ---------- context for secrets ----------
class _Context:
    """
    Compatibility facade for the old `context.get_secret(...)` pattern. In
    floom-docker, secrets are plain env vars; this reads from os.environ.
    """

    def get_secret(self, name: str, default: str = "") -> str:
        return os.environ.get(name, default)

    def get(self, name: str, default=None):
        return os.environ.get(name, default)


context = _Context()


# ---------- artifact helpers ----------
def save_artifact(name: str, content) -> None:
    """
    Save a named output. Bytes become base64 strings; strings pass through
    unchanged. The floom-docker entrypoint merges these into the action's
    return dict so they show up as outputs in the UI.
    """
    if isinstance(content, bytes):
        _COLLECTED_OUTPUTS[name] = base64.b64encode(content).decode("ascii")
    elif isinstance(content, bytearray):
        _COLLECTED_OUTPUTS[name] = base64.b64encode(bytes(content)).decode("ascii")
    else:
        _COLLECTED_OUTPUTS[name] = content


def save_dataframe(df, name: str) -> None:
    """
    Save a pandas DataFrame as a CSV artifact. pandas is not a hard dep of the
    shim; it's only required at the moment this function is called.
    """
    csv_text = df.to_csv(index=False)
    save_artifact(name, csv_text)


def save_file(path: str, name: str = None) -> None:
    """Bonus helper: save a file from disk as an artifact."""
    if name is None:
        name = os.path.basename(path)
    with open(path, "rb") as f:
        save_artifact(name, f.read())


__all__ = [
    "app",
    "context",
    "save_artifact",
    "save_dataframe",
    "save_file",
    "_get_collected_outputs",
    "_reset_collected_outputs",
]
