"""Run exactly one FinTrack pipeline cycle.

This entry point is used by scheduled CI runners.  The long-running Flask
service remains available for hosts that support it, while CI can execute the
same pipeline without needing a paid background service.
"""

from pipeline import process_and_store


if __name__ == "__main__":
    process_and_store()
