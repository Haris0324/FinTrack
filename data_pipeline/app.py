import atexit
import logging
import os
from datetime import datetime, timezone

from flask import Flask
from apscheduler.schedulers.background import BackgroundScheduler
from pipeline import process_and_store

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("fintrack.pipeline")

app = Flask(__name__)

def run_pipeline_cycle():
    """Run one cycle without allowing an exception to kill the scheduler."""
    try:
        result = process_and_store()
        logger.info("Pipeline cycle completed: %s", result)
    except Exception:
        # APScheduler keeps running, but the failure is visible in Render logs.
        logger.exception("Pipeline cycle failed; the next scheduled run will continue")
    # Module 6 scheduled jobs (digests, quiet-hours release, price alerts, weekly
    # reports) run even when scraping failed in this cycle.
    try:
        import notifier
        from pipeline import connect_to_db
        collection = connect_to_db()
        if collection is not None:
            logger.info("Notification jobs: %s", notifier.run_periodic_jobs(collection.database))
    except Exception:
        logger.exception("Notification jobs failed; they will retry next cycle")

# Render uses one Gunicorn worker (see render.yaml), so this process owns the
# scheduler.  The first cycle runs immediately after every restart/wake-up;
# later cycles run every five minutes.  coalesce/misfire settings prevent a
# backlog or overlapping scraper runs after Render pauses and resumes it.
scheduler = BackgroundScheduler(timezone="UTC")
scheduler.add_job(
    func=run_pipeline_cycle,
    trigger="interval",
    minutes=5,
    id="fintrack-pipeline-cycle",
    replace_existing=True,
    max_instances=1,
    coalesce=True,
    misfire_grace_time=300,
    next_run_time=datetime.now(timezone.utc),
)

scheduler.start()
atexit.register(lambda: scheduler.shutdown(wait=False))
logger.info("FinTrack scheduler started; first cycle runs immediately, then every 5 minutes")

@app.route('/')
def index():
    return "FinTrack Data Pipeline is running. Scraper executes every 5 minutes in the background."

if __name__ == '__main__':
    # When running locally, start the Flask dev server.
    # On Render, Gunicorn will serve the app.
    port = int(os.environ.get("PORT", 5000))
    app.run(host='0.0.0.0', port=port)
