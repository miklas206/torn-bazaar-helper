"""Build the independent, dependency-free first version. Old releases are untouched."""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent
header = """// ==UserScript==
// @name         Questionably Legal Bazaar Helper PC & PDA
// @namespace    SlightlyLegal.Torn.Bazaar
// @version      8.3.2
// @description  Automatic Bazaar prices and remembered Add quantities / stock reserves.
// @author       Miklas
// @license      MIT
// @contributionURL https://www.torn.com/profiles.php?XID=4254205
// @supportURL   https://github.com/miklas206/torn-bazaar-helper/issues
// @match        https://www.torn.com/bazaar.php*
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_xmlhttpRequest
// @connect      api.torn.com
// @connect      weav3r.dev
// @run-at       document-idle
// ==/UserScript==
"""
parts = [(ROOT / "src" / name).read_text() for name in ("model.js", "api.js", "overview.js", "app.js")]
style = json.dumps((ROOT / "src/styles.css").read_text(), ensure_ascii=False)
bundle = header + "\n(() => {\n'use strict';\n" + "\n".join(parts) + f"\nconst style = document.createElement('style');style.textContent = {style};document.head.appendChild(style);\nstartBazaarAuto(window, document);\n}})();\n"
(ROOT.parent / "bazaar-helper.user.js").write_text(bundle)
print("Built bazaar-helper.user.js")
