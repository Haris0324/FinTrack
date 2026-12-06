"""Run exactly one FinTrack pipeline cycle.

This entry point is used by scheduled CI runners.  The long-running Flask
service remains available for hosts that support it, while CI can execute the
same pipeline without needing a paid background service.
"""

from pipeline import process_and_store


if __name__ == "__main__":
    try:
        process_and_store()
    finally:
        # Module 6 scheduled jobs: digests, quiet-hours release, price alerts, weekly reports
        import notifier
        from pipeline import connect_to_db

        collection = connect_to_db()
        if collection is not None:
            print("Notification jobs:", notifier.run_periodic_jobs(collection.database))
