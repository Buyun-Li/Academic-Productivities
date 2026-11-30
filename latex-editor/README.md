# Folio: a local LaTeX editor that syncs with Overleaf

Folio runs on your own computer and opens in your web browser. You write and compile LaTeX locally (fast, works offline), and a **Sync** button exchanges changes with your Overleaf projects, so coauthors keep using overleaf.com as usual.

What it adds beyond Overleaf:

- **Private writing checker.** Grammar and spelling are checked on your computer by [Harper](https://writewithharper.com) and, optionally, [LanguageTool](https://languagetool.org) (a one-click install that catches much more, e.g. "The results is", "It's performance"). It comes with a **personal dictionary** and **your own style rules** (e.g. "utilize → use"). Nothing is uploaded.
- **Style advice** (optional, one click): [Vale](https://vale.sh) with the proselint and write-good rule sets flags clichés, wordiness, redundancy and misused words, and can flag AI-style phrasing.
- **Rewrite suggestions** (optional). Select text and press <kbd>Alt</kbd>+<kbd>R</kbd>: a language model running on your computer ([Ollama](https://ollama.com)) polishes, shortens or clarifies the passage, with the paper's title, abstract and surrounding text as context. Every suggestion is checked for changed citations, references or math and for AI-style phrasing before you accept it.
- **Reviewer comments linked to the manuscript.** Paste a referee report; Folio numbers each comment (R1.1, R1.2, …) in a response letter. Tag the places you changed in the manuscript, and jump between comment and change with <kbd>Ctrl</kbd>+click. A panel shows which comments are answered and which still need work.
- The basics: syntax highlighting, autocomplete for `\ref` / `\cite` / environments, PDF preview with click-to-source (SyncTeX), error list, history and word-level diffs of every sync, Vim keys (optional).

---

## Install (Windows, once)

You already have MiKTeX. You also need:

1. **Node.js** (runs Folio): download the **LTS** installer from <https://nodejs.org> and accept the defaults.
2. **Git for Windows** (talks to Overleaf): download from <https://git-scm.com/download/win> and accept the defaults.
3. **Folio itself**: in PowerShell, run
   ```powershell
   git clone https://github.com/Buyun-Li/Academic-Productivities.git "$HOME\Academic-Productivities"
   ```
   (or on GitHub: *Code → Download ZIP*, and unzip it somewhere).
4. In MiKTeX Console → **Settings**, set *"Missing packages"* to **"Always install"**, so compiling never stops to ask.

## Start Folio

Double-click **`latex-editor\start.bat`**. The first start installs Folio's components (about a minute); after that it opens your browser at <http://localhost:4417>.
Keep the black window open while you work; close it to stop Folio.

> Tip: right-click `start.bat` → *Send to* → *Desktop (create shortcut)*.

## Connect Overleaf (once)

1. On overleaf.com, click **Account → Account Settings → Git Integration → Generate token**, and copy the token.
2. In Folio: **Open from Overleaf**, paste the project's address (e.g. `https://www.overleaf.com/project/64a1…`) and the token. The token is saved on your computer only.

Folio downloads the project into `Documents\FolioProjects\<name>`.

## Everyday use

| To… | Do this |
|---|---|
| Compile | <kbd>Ctrl</kbd>+<kbd>S</kbd> or the **Compile** button (files also save automatically). Folio compiles the file you are looking at if it is a complete document (it has `\documentclass`), otherwise the project's main file. The PDF toolbar shows which file the PDF comes from. |
| Get coauthors' changes and send yours | **Sync** (the number on it = files you changed since the last sync) |
| See where you are in the PDF | <kbd>Alt</kbd>+<kbd>J</kbd> |
| Jump from the PDF to the source | double-click in the PDF |
| Fix an underlined word | hover it and pick a suggestion, *Add to dictionary*, or *Turn off this check* (<kbd>F8</kbd> jumps to the next one) |
| Rewrite a passage | select it, <kbd>Alt</kbd>+<kbd>R</kbd> |
| See what changed | **History** tab → click any sync |

**If Sync reports a conflict** (you and a coauthor edited the same lines): the file opens with both versions between `<<<<<<<` and `>>>>>>>` markers. Keep the text you want, delete the markers, and press **Sync** again.

## Responding to reviewers

1. **Reviews** tab → **+ Add reviewer comments**. Choose the reviewer (R1, R2, E for editor…), paste their report, press **Split into comments**, check the split, and **Add**. Folio creates (or extends) `response.tex` with one block per comment, each starting with a tag like `%@R1.3`, the comment in italics, and `Response. TODO`.
2. Write your responses in place of `TODO`. The panel shows which comments still say TODO.
3. In the manuscript, put the cursor on text you changed for a comment and click **Tag here** next to that comment. This adds `%@R1.3` at the end of the line. A tag can also go inside an existing comment: `% shortened, see @R1.3`.
4. <kbd>Ctrl</kbd>+click a tag to jump between the comment and the manuscript (repeat to visit each tagged place); hover a tag to read the comment.

Tags are LaTeX comments, so they never appear in the PDF and do not bother coauthors on Overleaf. If your response letter lives in a separate Overleaf project, download both projects into Folio and pick the letter from the *Response letter* list in the Reviews tab (it lists `.tex` files from all your projects).

## Optional: stronger grammar checking with LanguageTool

**Settings → Writing checker → Install LanguageTool.** Folio downloads LanguageTool (about 250 MB) and, if your PC has no Java 17+, a private copy of Java (about 50 MB) into `%APPDATA%\Folio\languagetool`. Nothing else on your PC changes. From then on it starts with Folio, and the status bar shows *Grammar: LanguageTool*.

- Harper still handles spelling (it knows your dictionary); LanguageTool adds grammar and style. Where both flag the same words, you see LanguageTool's explanation.
- *Extra style suggestions (picky mode)* adds advice on wordiness and tone; turn it off in Settings if it is too chatty.
- *Turn off this check* on any underline silences that warning everywhere. Turned-off checks are listed in Settings, where you can turn them back on.
- LanguageTool uses about 1 GB of memory while Folio runs.

## Optional: style advice with Vale

**Settings → Writing checker → Install Vale** (about 15 MB from Vale's official GitHub releases, checksum-verified). Folio ships three open-source rule packages (see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)):

- **proselint**: usage advice collected from style guides (clichés, redundancy, misused words, "et. al" → "et al.").
- **write-good**: wordiness, needless "There is/are", sentence-opening "So".
- **ai-tells**: phrasing typical of AI-generated text. It always checks rewrite suggestions; tick *Also flag AI-style phrasing in my text* to check your own writing too.

Rules that misfire in papers start turned off: passive voice, adverbs, "weasel words" (it flags "many"), Latin phrases ("a priori"), curly quotes and similar. Turn any rule on or off under *Choose individual Vale rules*, or use *Turn off this check* on an underline. Vale's advice is shown only where no other checker already says something.

You can add other Vale packages (for example from the [Vale package hub](https://vale.sh/hub/)) by unzipping them into `%APPDATA%\Folio\vale\styles`.

## Optional: rewrite suggestions with a local AI model

1. Install Ollama from <https://ollama.com/download>.
2. In PowerShell: `ollama pull llama3.1:8b` (a one-time download of about 5 GB).
3. Select text in Folio and press <kbd>Alt</kbd>+<kbd>R</kbd> (or click **Rewrite**), then pick: *Polish*, *Fix grammar only*, *More concise*, *Clearer*, *Less AI-sounding*, *More formal* or *Reviewer reply*. You can add your own instruction.

How the suggestions are made and checked:

- **Context.** The model also sees the paper's title, abstract, the current section heading and the paragraphs around your selection, so it keeps your terminology and notation. Only the selection is rewritten.
- **Rules.** It must keep every LaTeX command, citation, reference, label and all math exactly; must not add or remove facts or citations, or make claims stronger or weaker; must use your English variety; and must avoid typical AI vocabulary ("delve", "leverage", "crucial"…) and em dashes.
- **Checks.** Each suggestion is compared with your text: Folio flags any citation, reference, label, equation or `%@` tag that was dropped, changed or invented, and any AI-style phrase the model *added* (phrases already in your text are not counted). **Try again, fixing these** sends the problems back to the model. **Try another version** asks for a different wording.

Model choice: `llama3.1:8b` or `qwen2.5:7b` run on most laptops; with 16 GB+ of memory, `qwen2.5:14b` or `gemma3:12b` write noticeably better (change it in **Settings → Rewrite**). Researchers at NUS have released [XtraGPT](https://github.com/nuojohnchen/XtraGPT), models trained specifically on paper revisions; they can probably be imported into Ollama, but this has not been tested with Folio.

## Your settings and files

- Projects: `Documents\FolioProjects` (changeable in Settings).
- Settings, personal dictionary (`dictionary.txt`), style rules (`style-rules.json`) and compiled PDFs: `%APPDATA%\Folio`. Copy `dictionary.txt` and `style-rules.json` to keep them on another computer.
- Style rules are a list like this (patterns are [regular expressions](https://regexone.com)):
  ```json
  { "pattern": "\\bleverage\\b", "flags": "gi", "message": "Prefer \"use\".", "replacement": "use" }
  ```

## Troubleshooting

- **"Could not run pdflatex"**: set **Settings → General → TeX programs folder** to MiKTeX's `bin\x64` folder, usually `C:\Users\<you>\AppData\Local\Programs\MiKTeX\miktex\bin\x64` (or `C:\Program Files\MiKTeX\miktex\bin\x64`).
- **LanguageTool won't install**: check the internet connection and press *Try again*. If your university network needs a proxy, Folio uses the Windows `HTTPS_PROXY` setting. To start over, delete `%APPDATA%\Folio\languagetool`.
- **"Overleaf refused the login"**: generate a new token on Overleaf and paste it in **Settings → Overleaf**.
- **A package is missing**: Folio installs missing packages through MiKTeX automatically (the first compile of a new document can take a minute or two). If one cannot be installed, the PDF pane names it; install it in MiKTeX Console → Packages.
- **Port 4417 is busy**: Folio is probably already running; open <http://localhost:4417>.

## For developers

```bash
npm install
npm test        # unit + integration tests (checker, LaTeX masking, log parsing, reviews, Git sync;
                # LanguageTool tests run when a LanguageTool server is on 127.0.0.1:8081,
                # Vale tests when FOLIO_TEST_VALE_BIN points to a vale program)
npm start       # builds client/ into public/ and serves http://localhost:4417
```

Layout: `server/` (Express API: projects, compile, Git sync, checker, reviews, rewrite), `client/` (CodeMirror 6 editor, pdf.js viewer, UI), `test/`.
The server listens on 127.0.0.1 only and rejects requests from other websites.
