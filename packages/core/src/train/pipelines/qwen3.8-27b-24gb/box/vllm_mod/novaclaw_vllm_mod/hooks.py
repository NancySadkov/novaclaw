import importlib.abc
import importlib.util
import logging
import sys

logger = logging.getLogger("vllm.novaclaw_mod")

PENDING = {}
APPLIED = []
FAILED = []
REPORTED = set()


def report_once(key, message, *args):
    if key in REPORTED:
        return
    REPORTED.add(key)
    logger.exception(message, *args)


def note_once(key, message, *args):
    if key in REPORTED:
        return
    REPORTED.add(key)
    logger.info(message, *args)


def apply(name, module, patch):
    try:
        patch(module)
        APPLIED.append(f"{name}:{patch.__name__}")
        logger.info("novaclaw mod: %s applied to %s", patch.__name__, name)
    except Exception as error:
        FAILED.append(f"{name}:{patch.__name__}: {type(error).__name__}: {error}")
        logger.exception("novaclaw mod: %s could not be applied to %s; that part stays stock", patch.__name__, name)


class PatchingLoader(importlib.abc.Loader):
    def __init__(self, loader, name):
        self.loader = loader
        self.name = name

    def create_module(self, spec):
        return self.loader.create_module(spec)

    def exec_module(self, module):
        self.loader.exec_module(module)
        for patch in PENDING.pop(self.name, []):
            apply(self.name, module, patch)


class PatchingFinder(importlib.abc.MetaPathFinder):
    def find_spec(self, name, path, target=None):
        if name not in PENDING:
            return None
        for finder in sys.meta_path:
            if finder is self or not hasattr(finder, "find_spec"):
                continue
            spec = finder.find_spec(name, path, target)
            if spec is None or spec.loader is None:
                continue
            if not hasattr(spec.loader, "exec_module"):
                return spec
            spec.loader = PatchingLoader(spec.loader, name)
            return spec
        return None


FINDER = PatchingFinder()


def initialized(module):
    spec = getattr(module, "__spec__", None)
    return not getattr(spec, "_initializing", False)


def when_imported(name, patch):
    module = sys.modules.get(name)
    if module is not None and initialized(module):
        apply(name, module, patch)
        return
    PENDING.setdefault(name, []).append(patch)
    if FINDER not in sys.meta_path:
        sys.meta_path.insert(0, FINDER)


def wrapped(owner, attribute, around):
    original = getattr(owner, attribute)
    if getattr(original, "novaclaw_wrapped", False):
        return
    replacement = around(original)
    replacement.novaclaw_wrapped = True
    replacement.__name__ = getattr(original, "__name__", attribute)
    replacement.__wrapped__ = original
    setattr(owner, attribute, replacement)
