import json
import requests


def grottext(conf, data, jsonmsg):
    """Forward parsed Growatt inverter packets from Grott directly to Home Energy Panel."""
    url = "http://home-energy:3000/api/growatt/push"
    try:
        if isinstance(conf.extvar, dict) and "url" in conf.extvar:
            url = conf.extvar["url"]
    except Exception:
        pass

    try:
        payload = json.loads(jsonmsg) if isinstance(jsonmsg, str) else jsonmsg
        resp = requests.post(url, json=payload, timeout=3)
        if getattr(conf, "verbose", False):
            print(f"\t - Home Energy push ({resp.status_code}) -> {url}")
        return 0
    except Exception as err:
        if getattr(conf, "verbose", False):
            print(f"\t - Home Energy push failed: {err}")
        return 0
