# VanillaDesk - Local-First Knowledge & Workspace Manager

<p align="center">
  <a href="https://youtu.be/O8-uhmgFaos" target="_blank">
    <img src="https://img.shields.io/badge/Demo_Video-red?style=for-the-badge&logo=youtube&logoColor=white" alt="Video YouTube" />
  </a>
  <a href="https://dragoneblu-dev.github.io/VanillaDesk/" target="_blank">
    <img src="https://img.shields.io/badge/Try_It_Now-success?style=for-the-badge&logo=google-chrome&logoColor=white" alt="Prova l'App" />
  </a>
  <a href="https://github.com/dragoneblu-dev/VanillaDesk/archive/refs/heads/main.zip">
    <img src="https://img.shields.io/badge/Download_(ZIP)-blue?style=for-the-badge&logo=github&logoColor=white" alt="Scarica Repository" />
  </a>
</p>

Languages: [English](README.md) | [Italiano](README.it.md)

![Vanilla JS](https://img.shields.io/badge/Vanilla_JS-1572B6?style=for-the-badge&logo=javascript&logoColor=white)
![HTML5](https://img.shields.io/badge/HTML5-1572B6?style=for-the-badge&logo=html5&logoColor=white)
![CSS3](https://img.shields.io/badge/CSS3-1572B6?style=for-the-badge&logo=css3&logoColor=white)
![License](https://img.shields.io/badge/License-GPLv3-blue.svg?style=for-the-badge)
![Local First](https://img.shields.io/badge/Architecture-Local_First-success?style=for-the-badge)
![AI Assisted](https://img.shields.io/badge/AI_Assisted_Development-8A2BE2?style=for-the-badge&logo=openai&logoColor=white)

![VanillaDesk Banner](vanillaDesk.png)

VanillaDesk is not just a simple notepad. It’s a hybrid workspace that combines an **advanced WYSIWYG word processor** with a powerful **in-memory Relational Database Engine (RDBMS)**, visual graph studios, and programmable automations.

Everything runs at lightning speed, entirely in your browser. No servers, no clouds, no subscriptions, no build steps, no dependencies (Zero NPM, No React/Vue/Angular). Just pure, solid, and blazingly fast **Vanilla JavaScript**.

![Diario e Timeline](vanillaDesk2.png)
![Code & Kamban](vanillaDesk3.png)

## Why I Built VanillaDesk
Working as an IT professional in **AMS (Application Management Services)**, I constantly found myself managing repetitive tasks, log queries, code snippets, and fragmented documentation. I needed a tool as fast as a notepad but as powerful as a relational database, one that I could run on corporate machines without installing servers or relying on external Clouds blocked by strict firewalls. That’s how VanillaDesk was born.

## Key Features

* **100% Privacy & Dual Local-First Storage:** Your data never leaves your computer. Choose between:
  * **Local Disk Folder (*File System Access API*):** Saves fragmented JSON files (`notes/`, `databases/`, `assets/`) directly to a folder on your PC with atomic writes and 3-way conflict resolution.
  * **Browser Storage (*IndexedDB*):** Multi-workspace management directly inside the browser with offline JSON backup reminders—ideal for instant use, restricted corporate environments, or non-Chromium browsers.
* **Native Relational Databases (RDBMS):** Turn tables into **Kanban Boards**, **Calendars** (Day/Workweek/Week/Month/Year), **Gantt Charts (Timelines)** with drag-to-connect dependencies, or **Hierarchical WBS Trees**. Supports Relations, Backlinks, Rollups, Conditional Formatting (row & cell level), and **Pivot Tables / Charts** with continuous time-series.
* **Graph View & Workflow Studio:**
  * **Integrated Graph View:** Explore your entire knowledge base (Global or Local 3-hop network) with force-directed physics, tag/folder coloring, and instant navigation.
  * **Workflow & Node Graph Studio:** A dedicated 2D interactive node canvas for self-referencing databases with orthogonal obstacle-avoidance routing (R12), dynamic clustering, radar minimap, and SVG export.
* **Automation Engine & Macros:** Create Event/Cron Triggers and batch Actions (`UPDATE`, `INSERT`, `INSERT_SELECT`, `mailto:`). Fire chain updates, sound alerts, or modify hundreds of records in one click via programmable buttons.
* **Sandboxed JS Formulas:** Write pure JavaScript inside cells (`riga`, `righe`, `tabella`) for complex math, cross-database lookups, date math, and dynamic styling, complete with AI Prompt Generator and topological dependency resolution.
* **Rich WYSIWYG Editor & Built-in Media Tools:**
  * **Text & Layout:** Multi-cursor editing (`Ctrl+D`), drag & drop multi-column layouts, copyable & masked (password) snippets, operational **Daily Logs (Journals)**, **Code Blocks** with auto-syntax detection, and **Bookmarks** with background timers/alarms.
  * **Built-in Image Editor (Canvas):** Crop, draw boxes/arrows, add draggable text, highlight, blur sensitive data, and compress to WebP directly inside the app.
  * **Transclusion (Live Citations):** Dynamically embed a note, chapter, code block, or database anywhere. Edit the source, and all citations update in real time.
* **Global Search, Page Properties & Interoperability:**
  * Full-text & `#tag` search across notes, databases, footnotes, code, and journals with interactive hover previews.
  * **Import & Export:** Full **Obsidian Vault** import/export (folders, `[[Wikilinks]]`, YAML frontmatter, physical assets), Markdown, standalone HTML, CSV + JSON Schema, and self-installing **Modpacks** to share note+database modules safely.
* **Military-Grade Encryption & Crash Recovery:** Protect your entire workspace (both on disk and in IndexedDB) with native WebCrypto **AES-GCM 256-bit** encryption, backed by silent IndexedDB crash recovery and multi-note Undo/Redo history.
* **Customizable & Multilingual:** Native UI in **English, Italian, Spanish, and German**, 5 built-in color themes, custom CSS support (`custom-theme-builder.html`), and reading minimap.

## Architecture & Tech Stack
The engineering goal behind VanillaDesk is absolute longevity and zero technical debt from third-party frameworks.
* **Core:** HTML5, CSS3, ES6+ Vanilla JavaScript. Custom Caret Engine, DOM Sanitizer, and modular Widget architecture.
* **Storage:** File System Access API (Fragmented Disk Persistence + 3-Way Merge) + IndexedDB (Multi-Workspace, Asset Blob Store, Cache & Crash Recovery).
* **External Libraries:** The only bundled external dependency is `Chart.js` (with `chartjs-plugin-datalabels`, stored locally in `lib/`) for Pivot Dashboards.

## AI-Assisted Development (Pair-Programming)
To build this project, I adopted a modern AI-assisted development approach. The software architecture, business logic, in-memory database design, and overall UX are the result of my own vision and AMS background. LLM models acted as my "Co-Pilots" to accelerate boilerplate coding, optimize sorting/filtering algorithms, and refine the Vanilla CSS UI, always operating under strict, pre-defined architectural rules.

## How to Use (Zero Installation)
The application is a true serverless Single Page Application (SPA).
1. Clone or download the source code from this repository.
2. Double-click on `index.html` to open it in your browser.
3. Choose **"Local Disk Folder"** (to save files directly on your PC) or **"Browser Storage"** (to start immediately inside your browser).

ℹ️ **Browser Compatibility:**
* **Browser Storage (IndexedDB):** Works on all modern browsers (**Chrome, Edge, Brave, Opera, Firefox, Safari**).
* **Local Disk Folder (*File System Access API*):** Requires a Chromium-based browser (**Google Chrome, Microsoft Edge, Opera**) to read/write physical folders directly on your hard drive.

📧 **Email:** [dragoneblu@gmail.com](mailto:dragoneblu@gmail.com)

## License
This project is licensed under the **GNU General Public License v3.0 (GPLv3)**. You are free to use, study, modify, and distribute it under the terms of the GPLv3. See the [LICENSE](LICENSE) file for details.

Previous versions released before the license change remain available under the **MIT License**.