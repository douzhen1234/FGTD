from flask import Flask, request, jsonify
from scraper import check_query_with_spelling, process_data, DEFAULT_NCBI_EMAIL
from flask_cors import CORS
import logging
import queue
import sys
import os
import multiprocessing

# Disabilita i log di Flask e Werkzeug
log = logging.getLogger('werkzeug')
log.setLevel(logging.ERROR)


def get_base_path():
    if getattr(sys, 'frozen', False):
        return sys._MEIPASS
    else:
        return os.path.dirname(os.path.abspath(__file__))


app = Flask(__name__)
CORS(app)

# Configurazione logging
log_queue = queue.Queue()
log_path = os.path.join(os.path.expanduser('~'), 'app_logs.txt')

# Windows: la console usa cp936, che non sa codificare i caratteri unicode che
# arrivano dalle pagine NCBI (es. U+202F). Senza errors='replace' il logger
# esplode con UnicodeEncodeError a ogni record e si perde il log.
for _stream in (sys.stdout, sys.stderr):
    try:
        _stream.reconfigure(errors='replace')
    except Exception:
        pass

logging.basicConfig(
    level=logging.INFO,
    format='%(asctime)s - %(levelname)s - %(message)s',
    handlers=[
        logging.FileHandler(log_path, encoding='utf-8'),
        logging.StreamHandler(sys.stdout)
    ],
    force=True
)


class QueueHandler(logging.Handler):
    def emit(self, record):
        log_queue.put(self.format(record))


queue_handler = QueueHandler()
logging.getLogger().addHandler(queue_handler)


@app.route('/log', methods=['GET'])
def get_logs():
    """Polling endpoint used by ProcessingPage.js every second."""
    logs = []
    while not log_queue.empty():
        logs.append(log_queue.get())
    return jsonify(logs)


@app.route('/log/stream', methods=['GET'])
def stream_logs():
    """SSE endpoint — available for future use, not called by the current frontend."""
    def generate_logs():
        while True:
            try:
                log_message = log_queue.get(timeout=1)
                yield f"data: {log_message}\n\n"
            except queue.Empty:
                break
    return app.response_class(generate_logs(), mimetype='text/event-stream')


@app.route('/api/check_query', methods=['POST'])
def check_query():
    try:
        data = request.get_json() or {}
        query = data.get('query')
        raw_query = data.get('raw_query')
        apply_filters = data.get('apply_filters', False)
        filters = data.get('filters', {}) if apply_filters else None
        api_key = data.get('api_key')

        if not query:
            logging.error("Query is required")
            return jsonify({"status": "error", "message": "Query is required"}), 400

        logging.info(f"Checking query: {query} (Filters applied: {apply_filters})")

        res = check_query_with_spelling(query, filters=filters, api_key=api_key, raw_query=raw_query)

        return jsonify({
            "status": "success",
            "total_pages": res["total_pages"],
            "series_count": res["series_count"],
            "spelling_suggestion": res["spelling_suggestion"],
        })

    except Exception as e:
        logging.error(f"Error in check_query: {str(e)}")
        return jsonify({"status": "error", "message": str(e)}), 500


@app.route('/api/search', methods=['POST'])
def search():
    try:
        data = request.get_json() or {}
        query = data.get('query')
        raw_query = data.get('raw_query')
        email = (data.get('email') or DEFAULT_NCBI_EMAIL).strip()
        num_pages = data.get('num_pages', 2)
        keywords = data.get('keywords', '')
        m_s = data.get('m_s', '')
        file_type = data.get('file_type', 'excel')
        mode = data.get('mode', 'normal')
        generate_file = data.get('generate_file', True)
        remove = data.get('remove', True)
        apply_filters = data.get('apply_filters', False)
        filters = data.get('filters', {}) if apply_filters else None
        api_key = data.get('api_key')

        if not query:
            logging.error("Query is required")
            return jsonify({"status": "error", "message": "Query is required"}), 400

        logging.info(f"Starting search for query: {query}")
        num_pages = int(num_pages) if num_pages else 2

        result = process_data(
            query,
            email=email,
            num_pages1=num_pages,
            keyword1=keywords,
            m_s=m_s,
            file_type=file_type,
            mode=mode,
            generate_file=generate_file,
            remove=remove,
            filters=filters,
            api_key=api_key,
            raw_query=raw_query,
        )

        logging.info("Search completed successfully")
        return jsonify({
            "status": "success",
            "df_scores": result.get("df_scores", []),
            "pmid_list": result['pmid_list'],
            "gse_codes": result['gse_codes'],
            "dataframe": result["dataframe"],
            "file_path": result['file_path'],
            "json_data": result["json_data"],
            "spelling_correction": result.get("spelling_correction"),
        })
    except Exception as e:
        logging.error(f"An error occurred: {str(e)}")
        return jsonify({"status": "error", "message": str(e)}), 500


if __name__ == '__main__':
    # --- FIX PER WINDOWS + PYINSTALLER + FLASK ---
    multiprocessing.freeze_support()
    # ---------------------------------------------

    try:
        port = 5000
        logging.info("Ready to Run version 3.1.1")
        # debug=False è OBBLIGATORIO per PyInstaller (il reloader rompe l'app congelata)
        app.run(port=port, host='127.0.0.1', debug=False)
    except Exception as e:
        logging.error("An error occurred: %s", str(e), exc_info=True)
