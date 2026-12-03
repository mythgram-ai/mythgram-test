Native agent tools.
- I got this tools schema from another agent so anything if wrong then you can fix. 

tools:

## 1. `file_write`

- **What it does:** Creates a new file or completely overwrites an existing file, automatically creating parent directories, required absolute file path. 

```json
{
  "type": "function",
  "function": {
    "name": "file_write",
    "description": "Create a new file or completely overwrite an existing file with the provided content. Parent directories are created automatically. Use this for creating files or fully rewriting them, use only absolute path.",
    "parameters": {
      "type": "object",
      "properties": {
        "file_path": {
          "type": "string",
          "description": "Path of the file to create or overwrite, absolute path."
        },
        "content": {
          "type": "string",
          "description": "The full content to write to the file. Overwrites any existing file."
        }
      },
      "required": [
        "file_path",
        "content"
      ],
      "additionalProperties": false
    }
  }
}
```

---

## 2. `file_read`

- **What it does:** Reads and returns up to 4,000 lines of a local file from an absolute path, with optional `offset`, `limit`, and `cat -n` style line numbers.
- add tool limit = 4000 lines max read only. 
```json
{
  "type": "function",
  "function": {
    "name": "file_read",
    "description": "Reads and returns the content of a specified file from the local filesystem.\n\nUsage:\n- file_path must be an absolute path\n- reads up to 4000 lines with optional offset/limit\n  - Use offset and limit parameters for large files to read specific sections\n  - Lines longer than 4000 chars are truncated\n  - Returns the raw file content with no line numbers by default; set return_line_number=true to have each line prefixed with its line number in `cat -n` style\n  - The first_line/last_line metadata fields always report which lines were returned",
    "parameters": {
      "type": "object",
      "properties": {
        "file_path": {
          "type": "string",
          "minLength": 1,
          "description": "The absolute path to the file to read."
        },
        "limit": {
          "type": "integer",
          "minimum": 1,
          "description": "Optional number of lines to read from the text file. Use for large files to limit output. Must be 1 or greater. If omitted, reads up to 4000 lines by default"
        },
        "offset": {
          "type": "integer",
          "minimum": 1,
          "description": "Optional line number to start reading from (1-based). Use with limit to read specific sections of large files. Must be 1 or greater. If omitted, starts from line 1"
        },
        "return_line_number": {
          "type": "boolean",
          "description": "Optional flag controlling whether the returned content is prefixed with line numbers. When true, each line is rendered in `cat -n` style (right-aligned line number, two spaces, then the line content, e.g. \"     1  import fs\"). When false or omitted, the raw file content is returned with no line numbers. Default: false"
        }
      },
      "required": [
        "file_path"
      ],
      "additionalProperties": false
    }
  }
}
```

---

## 3. `file_list`

- **What it does:** Lists the files and subdirectories directly inside a specified directory required absolute file path.

```json
{
  "type": "function",
  "function": {
    "name": "file_list",
    "description": "List the files and directories directly inside the given directory of the workspace. Use this to discover what files exist before reading or editing them.",
    "parameters": {
      "type": "object",
      "properties": {
        "path": {
          "type": "string",
          "default": ".",
          "description": "Directory path (only absolute file path) to list."
        }
      },
      "additionalProperties": false
    }
  }
}
```

---

## 4. `read_directory`

- **What it does:** Reads all supported text files in a directory (recursively by default, or top-level only when `read_only_files=true`) and returns their complete contents with paths while skipping VCS data, dependencies, build artifacts, and binary files required absolute file path.
- add limits = 50k lines (if the total contant is over the 50,000 lines then return structure error to llm)
```json
{
  "type": "function",
  "function": {
    "name": "read_directory",
    "description": "Read all supported text files in a directory in a single tool call and return their complete contents with their paths. Use this to load a whole folder quickly instead of calling file_read for every file. Set read_only_files=true to read only the files directly inside the directory (ignoring subdirectories); otherwise files in all subdirectories are read recursively. VCS data, dependencies, build artifacts, and binary files are skipped. If the combined content would exceed the available context budget, the tool returns a structured error listing the files and their sizes instead of partial or truncated content — in that case read the files you need individually with file_read.",
    "parameters": {
      "type": "object",
      "properties": {
        "directory_path": {
          "type": "string",
          "minLength": 1,
          "description": "Absolute path of the directory to read."
        },
        "read_only_files": {
          "type": "boolean",
          "description": "If true, read only the files directly inside the given directory and ignore subdirectories. If false or omitted, recursively read files in all subdirectories. Default: false"
        }
      },
      "required": [
        "directory_path"
      ],
      "additionalProperties": false
    }
  }
}
```

---

## 5. `grep`

- **What it does:** Performs a fast ripgrep-powered regular expression search across files or directories (capped at 50 matches) with optional glob filtering via `include`.

```json
{
  "type": "function",
  "function": {
    "name": "grep",
    "description": "Fast text-based regex search that finds exact pattern matches within files or directories, utilizing the ripgrep command for efficient searching.\nResults will be formatted in the style of ripgrep and can be configured to include line numbers and content.\nTo avoid overwhelming output, the results are capped at 50 matches.\nUse the include or exclude patterns to filter the search scope by file type or specific paths.\n\nThis is best for finding exact text matches or regex patterns.\nMore precise than semantic search for finding specific strings or patterns.\nThis is preferred over semantic search when we know the exact symbol/function name/etc. to search in some set of directories/file types.\n\nUsage:\n- Supports full regex syntax (eg. \"log.*Error\", \"function\\s+\\w+\", etc.)\n- Filter files by pattern with the `include` parameter (eg. \"*.js\", \"*.{ts,tsx}\")\n- If you need to identify/count the number of matches within files, use the Bash tool with `rg` (ripgrep) directly. Do NOT use `grep`",
    "parameters": {
      "type": "object",
      "properties": {
        "pattern": {
          "type": "string",
          "minLength": 1,
          "description": "The regular expression (regex) pattern to search for within file contents (e.g. 'function\\s+myFunction', 'import\\s+\\{.*\\}\\s+from\\s+.*')"
        },
        "path": {
          "type": "string",
          "description": "The absolute path to the directory to search within. If omitted, searches the current working directory (the workspace root)"
        },
        "include": {
          "type": "string",
          "description": "A glob pattern to filter which files are searched (e.g. '*.js', '*.{ts,tsx}', 'src/**'). If omitted, searches all files"
        }
      },
      "required": [
        "pattern"
      ],
      "additionalProperties": false
    }
  }
}
```

---

## 6. `astgrep`

- **What it does:** Searches code files using structural AST patterns with `$UPPERCASE` wildcards across 20+ programming languages, returning matching file paths, line numbers, and code context.

```json
{
  "type": "function",
  "function": {
    "name": "astgrep",
    "description": "Searches for AST patterns within code files using structural matching. Supports multiple programming languages and returns matches with file paths, line numbers, and code context. YOU MUST USE THIS TOOL WHENEVER YOU WANT TO SEARCH FOR CODE. Usage: AST patterns use code-like patterns with wildcards (e.g. 'function $NAME($ARGS) { $BODY }', 'import $MODULE from \"$PATH\"'). Wildcards use $UPPERCASE for capturing parts (e.g. $NAME, $ARGS, $BODY). Language auto-detection detects the programming language from file extensions. Filter files by pattern with the `include` parameter (e.g. '*.js', '*.{ts,tsx}'). Supports 20+ programming languages including JavaScript, TypeScript, Python, Java, Go, Rust, etc.",
    "parameters": {
      "type": "object",
      "properties": {
        "pattern": {
          "type": "string",
          "minLength": 1,
          "description": "AST pattern to search for (e.g. 'function $NAME($ARGS) { $BODY }', 'class $CLASS extends $PARENT', 'import $MODULE from \"$PATH\"'). Use $UPPERCASE wildcards to capture variable parts."
        },
        "path": {
          "type": "string",
          "description": "The absolute path to the directory to search within. If omitted, searches the current working directory (the workspace root)"
        },
        "include": {
          "type": "string",
          "description": "A glob pattern to filter which files are searched (e.g. '*.js', '*.{ts,tsx}', 'src/**'). If omitted, searches all files"
        },
        "language": {
          "type": "string",
          "description": "Programming language for AST parsing (e.g. 'javascript', 'python', 'typescript'). If omitted, auto-detects from file extensions"
        }
      },
      "required": [
        "pattern"
      ],
      "additionalProperties": false
    }
  }
}
```

---

## 7. `glob`

- **What it does:** Recursively finds files and directories matching a glob pattern within a target directory (or the current working directory), returning up to 100 matching paths.

```json
{
  "type": "function",
  "function": {
    "name": "glob",
    "description": "Find files and directories matching a glob pattern. Searches recursively within the specified directory or the current working directory when no path is provided. Returns matching file paths, up to 100 results.",
    "parameters": {
      "type": "object",
      "properties": {
        "pattern": {
          "type": "string",
          "minLength": 1,
          "description": "The glob pattern to match files against, such as '**/*.ts', '*.json', or 'src/**'."
        },
        "path": {
          "type": "string",
          "description": "Optional directory to search in. If omitted, the current working directory is used. Must be a valid directory path."
        }
      },
      "required": [
        "pattern"
      ],
      "additionalProperties": false
    }
  }
}
```

---

## 8. `str_replace`

- **What it does:** Performs an exact string replacement inside a file, replacing a unique match (or every match if `replace_all=true`) of `old_string` with `new_string`, required absolute file path.
- make sure the old str lines deletes too, not just text replacement
```json
{
  "type": "function",
  "function": {
    "name": "str_replace",
    "description": "Perform an exact string replacement inside a file. old_string must match the file content exactly (including indentation and newlines). The matched text — and its lines — is fully removed and replaced by new_string. Fails if old_string is not found, or is not unique unless replace_all is true.",
    "parameters": {
      "type": "object",
      "properties": {
        "file_path": {
          "type": "string",
          "description": "Path of the file to edit, absolute file path only."
        },
        "old_string": {
          "type": "string",
          "description": "The exact text/code block to find and remove. The matched text (including its full lines) is deleted and replaced by new_string."
        },
        "new_string": {
          "type": "string",
          "description": "The replacement text/code. Use an empty string to delete the matched block entirely."
        },
        "replace_all": {
          "type": "boolean",
          "default": false,
          "description": "Replace every occurrence of old_string instead of requiring a single unique match."
        }
      },
      "required": [
        "file_path",
        "old_string",
        "new_string"
      ],
      "additionalProperties": false
    }
  }
}
```

---

## 9. `apply_patch`

- **What it does:** Applies a structured, atomic multi-file patch (`*** Begin Patch` ... `*** End Patch`) to add, update, rename, or delete files at absolute paths after validating all operations upfront.

```json
{
  "type": "function",
  "function": {
    "name": "apply_patch",
    "description": "Edit files by applying a structured, file-oriented patch instead of rewriting whole files. Pass ONE 'input' string wrapped in '*** Begin Patch' ... '*** End Patch'. Each file section is one operation: '*** Add File: <path>' (create a new file; every following line starts with '+'), '*** Update File: <path>' (edit in place; optional '*** Move to: <path>' to rename, then '@@' hunks whose lines start with ' ' for context, '-' to REMOVE/delete a line, or '+' to ADD a line), or '*** Delete File: <path>'. '-' lines are physically deleted from the file, not just replaced. Paths MUST be absolute (start with '/'). The tool validates the whole patch and verifies every operation can be applied BEFORE writing — on any structural or apply error NO file is changed and a precise error is returned. Prefer this for surgical, multi-file, token-efficient edits.",
    "parameters": {
      "type": "object",
      "properties": {
        "input": {
          "type": "string",
          "minLength": 1,
          "description": "The full apply_patch command to execute — a single string beginning with '*** Begin Patch' and ending with '*** End Patch'. Inside the envelope, use '*** Add File: <path>', '*** Update File: <path>' (optionally followed by '*** Move to: <path>' and one or more '@@' hunks), or '*** Delete File: <path>'. In a hunk, prefix each line with ' ' (context), '-' (remove the line) or '+' (add the line). Paths MUST be absolute (start with '/')."
        }
      },
      "required": [
        "input"
      ],
      "additionalProperties": false
    }
  }
}
```
add this exact instructions in system prompt for this tool only (don't cut or summarize this by your own, add same exact unchanged):

# Editing files with apply_patch
Use the \`apply_patch\` tool to edit files.
Your patch language is a stripped-down, file-oriented diff format designed to be easy to parse and safe to apply. You can think of it as a high-level envelope:

*** Begin Patch
[ one or more file sections ]
*** End Patch

Within that envelope, you get a sequence of file operations.
You MUST include a header to specify the action you are taking.
Each operation starts with one of three headers:

*** Add File: <path> - create a new file. Every following line is a + line (the initial contents).
*** Delete File: <path> - remove an existing file. Nothing follows.
*** Update File: <path> - patch an existing file in place (optionally with a rename).

May be immediately followed by *** Move to: <new path> if you want to rename the file.
Then one or more "hunks", each introduced by @@ (optionally followed by a hunk header).
Within a hunk each line starts with:
+ for a new line to add, - for an existing line to remove, and a single space for a context line that is kept.
A "-" line DELETES that whole line from the file (it is not a text replacement — the old line is removed and any "+" lines take its place).

For instructions on [context_before] and [context_after]:
- By default, show 3 lines of code immediately above and 3 lines immediately below each change. If a change is within 3 lines of a previous change, do NOT duplicate the first change's [context_after] lines in the second change's [context_before] lines.
- If 3 lines of context is insufficient to uniquely identify the snippet of code within the file, use the @@ operator to indicate the class or function to which the snippet belongs. For instance, we might have:
@@ class BaseClass
[3 lines of pre-context]
- [old_code]
+ [new_code]
[3 lines of post-context]

- If a code block is repeated so many times in a class or function such that even a single @@ statement and 3 lines of context cannot uniquely identify the snippet of code, you can use multiple @@ statements to jump to the right context. For instance:

@@ class BaseClass
@@ 	 def method():
[3 lines of pre-context]
- [old_code]
+ [new_code]
[3 lines of post-context]

The full grammar definition is below:
Patch := Begin { FileOp } End
Begin := "*** Begin Patch" NEWLINE
End := "*** End Patch" NEWLINE
FileOp := AddFile | DeleteFile | UpdateFile
AddFile := "*** Add File: " path NEWLINE { "+" line NEWLINE }
DeleteFile := "*** Delete File: " path NEWLINE
UpdateFile := "*** Update File: " path NEWLINE [ MoveTo ] { Hunk }
MoveTo := "*** Move to: " newPath NEWLINE
Hunk := "@@" [ header ] NEWLINE { HunkLine } [ "*** End of File" NEWLINE ]
HunkLine := (" " | "-" | "+") text NEWLINE

A full patch can combine several operations:

*** Begin Patch
*** Add File: ${workspaceRoot}/hello.txt
+Hello world
*** Update File: ${workspaceRoot}/src/app.py
*** Move to: ${workspaceRoot}/src/main.py
@@ def greet():
-print("Hi")
+print("Hello, world!")
*** Delete File: ${workspaceRoot}/obsolete.txt
*** End Patch

It is important to remember:
- You must include a header with your intended action (Add/Delete/Update).
- You must prefix new lines with \`+\` even when creating a new file.
- File references can only be ABSOLUTE paths (starting with "/") — NEVER RELATIVE PATHS.
- Removed ("-") lines are physically deleted from the file; do not leave the old line behind.
- Read the file first so your context lines and "-" lines match the current content EXACTLY (including indentation).
- The tool validates and dry-runs the whole patch before writing: if any part is malformed or a context/"-" block cannot be found, NOTHING is written and you get a precise error. Fix the patch and retry.


---

## 10. `read_image`

- **What it does:** Loads an image from a local path or live URL as a vision input into the conversation so the model can visually inspect, analyze, or read from it, required absolute file path.

```json
{
  "type": "function",
  "function": {
    "name": "read_image",
    "description": "Read a image from local file system or read an image by its live url.\n\nThe loaded image is attached to the conversation as a vision input, so in your next step you can visually analyze it (describe the content, read text/OCR, inspect a UI screenshot, compare images, etc.).\n\nSupported image formats: .jpg, .jpeg, .png, .gif, .webp, .heic, .heif.\n\nUsage:\n- file_path must be an absolute workspace path (the workspace-relative path reported by file_list also works) OR a live hosted image URL such as https://example.com/images/image.png\n- This tool only works with models that support image inputs.",
    "parameters": {
      "type": "object",
      "properties": {
        "file_path": {
          "type": "string",
          "minLength": 1,
          "description": "Absolute path starting Example: project/src/image.png Or enter a live image url example: https://example.com/images/image.png"
        }
      },
      "required": [
        "file_path"
      ],
      "additionalProperties": false
    }
  }
}
```
- this tool must to not work if the llm model don't have vision inputs, or capabilities.
---

## 11. `scan_qr_code`

- **What it does:** Scans an image file and returns the decoded QR code data. required absolute file path.

```json
{
  "type": "function",
  "function": {
    "name": "scan_qr_code",
    "description": "Scan and decode QR codes from an image file. Provide absolute file path to the image containing the QR code. The tool returns the decoded QR code data.",
    "parameters": {
      "type": "object",
      "properties": {
        "image_path": {
          "type": "string",
          "minLength": 1,
          "description": "Absolute file path to the image file containing the QR code."
        }
      },
      "required": [
        "image_path"
      ],
      "additionalProperties": false
    }
  }
}
```
scan image using a library 

---

## 12. `fetch_text_from_image`

- **What it does:** Extracts and reads text (OCR) from an image provided via an absolute local file path or a publicly accessible HTTP/HTTPS URL.

```json
{
  "type": "function",
  "function": {
    "name": "fetch_text_from_image",
    "description": "Use this tool whenever you need to extract, read, or analyze text contained in an image. Provide the image source as either a publicly accessible HTTP/HTTPS image URL or an absolute file path. Use this tool when a task requires reading screenshots, scanned documents, photographs, receipts, signs, handwritten notes, or other images containing text. Pass the image source in the image_source parameter. Ensure that local file paths are absolute and that remote image URLs are accessible. After receiving the result, use the extracted text to continue the user's task.",
    "parameters": {
      "type": "object",
      "properties": {
        "image_source": {
          "type": "string",
          "minLength": 1,
          "description": "The image to process. Provide either a publicly accessible HTTP/HTTPS image URL or an absolute local file path."
        }
      },
      "required": [
        "image_source"
      ],
      "additionalProperties": false
    }
  }
}
```
- use this library for ocr = "tesseract.js" latest version only. 

---

## 13. `archive_files`

- **What it does:** Packages a source directory or list of absolute file paths into an archive (`zip`, `tar`, `tar.gz`, `tar.bz2`, `tar.xz`, `tar.lz4`, `tar.zst`, or `7z`) in an output directory, with optional password encryption and overwrite control, required absolute file path.

```json
{
  "type": "function",
  "function": {
    "name": "archive_files",
    "description": "Create an archive from a directory or a list of absolute file paths. Select the archive name and format, specify the output directory, and optionally set a password if supported. Provide exactly one source: source_directory or file_paths.",
    "parameters": {
      "type": "object",
      "properties": {
        "archive_name": {
          "type": "string",
          "minLength": 1,
          "description": "Name of the output archive file, without the extension. Example: backup_2026"
        },
        "archive_format": {
          "type": "string",
          "enum": [
            "zip",
            "tar",
            "tar.gz",
            "tar.bz2",
            "tar.xz",
            "tar.lz4",
            "tar.zst",
            "7z"
          ],
          "description": "Format of the archive to create."
        },
        "output_directory": {
          "type": "string",
          "minLength": 1,
          "description": "Absolute directory path where the resulting archive will be saved. Example: /home/user/archives"
        },
        "source_directory": {
          "type": "string",
          "minLength": 1,
          "description": "Absolute path of a directory whose contents should be archived recursively. Use this or file_paths, but not both. Example: /home/user/documents"
        },
        "file_paths": {
          "type": "array",
          "items": {
            "type": "string",
            "minLength": 1
          },
          "minItems": 1,
          "description": "List of absolute paths to files to include in the archive. Use this or source_directory, but not both. Example: [\"/home/user/report.pdf\", \"/home/user/notes.txt\"]"
        },
        "password": {
          "type": "string",
          "minLength": 1,
          "description": "Optional password for archive encryption, if supported by the selected format."
        },
        "overwrite": {
          "type": "boolean",
          "default": false,
          "description": "Whether to overwrite an existing archive with the same output path and filename. Defaults to false."
        }
      },
      "required": [
        "archive_name",
        "archive_format",
        "output_directory"
      ],
      "additionalProperties": false
    }
  }
}
```

---

## 14. `extract_archive`

- **What it does:** Extracts an archive (optionally password-protected) into a newly created folder named after the archive in the same directory and returns the extracted folder path.

```json
{
  "type": "function",
  "function": {
    "name": "extract_archive",
    "description": "Extract files from an archive file. Provide the absolute path to the archive file and an optional password if it is encrypted. Files are extracted into a new folder named after the archive (without its extension) in the same directory as the archive; the path of that folder is returned. Supports any archive of a supported format, not only those created by archive_files.",
    "parameters": {
      "type": "object",
      "properties": {
        "archive_path": {
          "type": "string",
          "minLength": 1,
          "description": "Absolute path to the archive file. Example: /home/user/downloads/archive.zip"
        },
        "password": {
          "type": "string",
          "nullable": true,
          "description": "Password for an encrypted archive. Use null if the archive is not password-protected."
        }
      },
      "required": [
        "archive_path",
        "password"
      ],
      "additionalProperties": false
    }
  }
}
```

---

## 15. `shall_tool`

- **What it does:** Executes a bash command in a persistent shell session (synchronously up to 180 seconds, or in the background when `wait_for_output=false`).
- add shall tool time max out = 3 minutes

```json
{
  "type": "function",
  "function": {
    "name": "shall_tool",
    "description": "Executes a bash command in a persistent shell session\n\nUsage notes:\n- To run multiple commands, join them with ';' or '&&'. Do not use newlines\n- For long-running tasks (e.g., deployments), set `wait_for_output` to False, You can specify an optional timeout in seconds (up to 180 seconds). If not specified, commands will timeout after 60 seconds",
    "parameters": {
      "type": "object",
      "properties": {
        "command": {
          "type": "string",
          "description": "The shell command to run, e.g. 'npm install', 'ls -la', 'node script.js'."
        },
        "session_name": {
          "type": "string",
          "default": "default",
          "description": "Logical session/label for grouping related commands. For background commands (wait_for_output=false)."
        },
        "timeout": {
          "type": "integer",
          "minimum": 1,
          "maximum": 180,
          "default": 60,
          "description": "The timeout for the command in seconds. Maximum is 180 seconds."
        },
        "wait_for_output": {
          "type": "boolean",
          "default": true,
          "description": "If true (default) wait for the command to finish and return stdout/stderr/exit_code. If false, start the command in the background and return immediately with the PID."
        }
      },
      "required": [
        "command"
      ],
      "additionalProperties": false
    }
  }
}
```



Llm models providers:

providers:

- make sure you create each file for each provider.

# LLM providers

| Provider ID | Provider | Base URL | Model-fetch URL |
| --- | --- | --- | --- |
| `openrouter` | OpenRouter | `https://openrouter.ai/api/v1` | `GET {base}/models` |
| `groq` | Groq | `https://api.groq.com/openai/v1` | `GET {base}/models` |
| `nvidia` | NVIDIA NIM | `https://integrate.api.nvidia.com/v1` | `GET {base}/models` |
| `fireworks` | Fireworks AI | `https://api.fireworks.ai/inference/v1` | `GET {base}/models` |
| `ollama_cloud` | Ollama Cloud | `https://ollama.com/api/v1` | `GET {apiRoot}/tags` — default full URL: `https://ollama.com/api/tags`; `{apiRoot}` is `{base}` with trailing `/v1` removed. |
| `local` | Local Models (Ollama default) | `http://localhost:11434/v1` | `GET {base}/models`; LM Studio alternative base: `http://localhost:1234/v1`. A bare host is normalized by appending `/v1`. |
| `opencode_zen` | OpenCode Zen | `https://opencode.ai/zen/v1` | `GET {base}/models` |
| `aihubmix` | AIHubMix | `https://api.aihubmix.com/v1` | `GET {base}/models` |
| `blueclaw` | Blue Claw | `https://openai.blueclaw.network/v1` | `GET {base}/models` |
| `requesty` | Requesty | `https://router.requesty.ai/v1` | `GET {base}/models` |
| `unorouter` | UnoRouter | `https://api.unorouter.com/v1` | `GET {base}/models` |
| `vercel_ai_gateway` | Vercel AI Gateway | `https://ai-gateway.vercel.sh/v1` | `GET {base}/models` |
| `zenmux` | ZenMux | `https://zenmux.ai/api/v1` | `GET {base}/models` |
| `kilo_code` | Kilo Code | `https://api.kilo.ai/api/gateway` | `GET {base}/models` |
| `chutes` | Chutes | `https://llm.chutes.ai/v1` | `GET {base}/models` |
| `cohere` | Cohere | `https://api.cohere.ai/compatibility/v1` | `GET {base}/models`; the adapter falls back to a built-in model list if discovery fails or returns an unusable response. |
| `mistral` | Mistral AI | `https://api.mistral.ai/v1` | `GET {base}/models` |
| `cerebras` | Cerebras | `https://api.cerebras.ai/v1` | `GET {base}/models` |
| `sambanova` | SambaNova | `https://api.sambanova.ai/v1` | `GET {base}/models` |
| `huggingface` | Hugging Face | `https://router.huggingface.co/v1` | `GET {base}/models` |
| `pollinations` | Pollinations AI | `https://gen.pollinations.ai/v1` | `GET {base}/models` |
| `z_ai` | Z.ai (Zhipu AI) | `https://open.bigmodel.cn/api/paas/v4/` | `GET {base}/models` |
| `siliconflow` | SiliconFlow | `https://api.siliconflow.com/v1` | `GET {base}/models` |
| `airforce` | Airforce AI | `https://api.airforce/v1` | `GET {base}/models` |
| `inceptionlabs` | Inception Labs | `https://api.inceptionlabs.ai/v1` | `GET {base}/models` |
| `deepseek` | DeepSeek | `https://api.deepseek.com/v1` | `GET {base}/models` |
| `routeway` | Routeway | `https://api.routeway.ai/v1` | `GET {base}/models` |
| `opentyphoon` | OpenTyphoon | `https://api.opentyphoon.ai/v1` | `GET {base}/models` |
| `sarvam` | Sarvam AI | `https://api.sarvam.ai/v1` | `GET {base}/models` |
| `sealion` | SEA-LION | `https://api.sea-lion.ai/v1` | `GET {base}/models` |
| `openadapter` | OpenAdapter | `https://api.openadapter.in/v1` | `GET {base}/models` |
| `xkiro` | xKiro AI | `https://api.xkiro.com/v1` | `GET {base}/models` |
| `apinex` | APInex | `https://api.apinex.bond/v1` | `GET {base}/models` |
| `cline` | Cline | `https://api.cline.bot/api/v1` | `GET {base}/models` |
| `tokenharbor` | Token Harbor | `https://tokenharbor.ai/v1` | `GET {base}/models` |
| `commandcode` | Command Code | `https://api.commandcode.ai/provider/v1` | `GET {base}/models` |
| `codecraftapi` | CodeCraft API | `https://codecraftapi.com/v1` | `GET {base}/models` |
| `custom_<id>` | Custom chat provider | User-supplied | User-configured URL; defaults to `GET {base}/models`. A custom `modelsUrl` can be an absolute URL or a path relative to the base URL. |



- add all of this
- some models provider required special headers so perform comprehensive search on this ai models providers and then implement.