# Rove privacy policy

Last updated: 24 December 2026

Rove is a Chrome extension that carries out tasks in your browser tabs with an AI model you choose. This policy covers the extension from the Chrome Web Store and from this repository.

## The short version

- Rove has no account, no server and no analytics. Its developer receives nothing from you: no usage data, no crash reports, no page content.
- What Rove keeps stays in your Chrome profile on your computer.
- Rove sends data only to the services you set up in it, such as your AI model's endpoint, and only to do what you asked.

## What Rove keeps on your computer

Stored in your Chrome profile (Chrome's extension storage and IndexedDB):

- Your settings: endpoints, chosen models, instructions, site rules, appearance, schedules.
- The API keys you enter for model, web search and transcription services.
- Your chat history: your messages, the model's replies, the steps Rove took, and the screenshots and page text it read while working.

This stays on your computer until you delete it. You can delete chats in Rove's history, export or restore everything under Settings > Backup, and remove all of it by uninstalling Rove.

## What Rove sends, and where

Rove sends data only to services you configure, when a task needs them:

- **Your AI model's endpoint** (for example OpenAI, OpenRouter, Google Gemini, Groq, or a server on your own computer). Rove sends your request and the files you attach, its instructions, the text, addresses and screenshots of the pages it works on for the task, and the results of its earlier steps, with the API key you entered for that endpoint. When a task looks for a tab or a download, the titles and addresses of your open tabs, or the names and addresses of your recent downloads, are sent too; sites you block in Rove are left out. The provider handles this data under its own privacy policy.
- **A web search service**, only if you turn web search on (Tavily, Exa, Parallel or Gemini). Rove sends the search query the model writes, with your key for that service.
- **Voice input.** If you use Chrome's built-in dictation, Chrome's speech recognition service turns your speech into text. If you choose a transcription service instead, Rove sends your recorded audio to the endpoint you entered, with your key.
- **Apps on your computer through MCP**, only if you turn on Settings > Connected apps. Rove then talks to apps such as Claude Code through a server on your own computer (127.0.0.1), protected by a token. Those apps receive the results of the browser actions they ask for.

Rove reads and acts on a web page only while a task you started (or a scheduled task you created) is working in that tab, or when you share the page with it. It does not watch your browsing.

If you turn on the "Read console and network" tool (off until you do), Rove can also read the console messages, errors and network requests of the tab it is working in, and the response to a request when asked for it. They are held in memory while Rove is attached to that tab, and what a task or a connected app reads of them goes where its other page content goes. Rove removes cookies, authorization headers and values that look like passwords or keys first, but cannot recognise every one.

Rove asks you to agree to this before you connect your first model.

## What Rove does not do

- It does not sell or share your data, and does not use it for advertising, credit decisions or anything other than the task you asked for.
- It does not send data to its developer or to any service you did not set up.
- It does not load or run code from the internet. All of its code ships in the extension. (The build on GitHub also has an optional "Run page script" tool, off until you turn it on, that runs a script the model writes in the page it is working on. The Chrome Web Store build does not have it.)

## Limited use

The use of information received from Google APIs will adhere to the [Chrome Web Store User Data Policy](https://developer.chrome.com/docs/webstore/program-policies/user-data-faq), including the Limited Use requirements.

## Permissions

Rove uses Chrome's debugger permission to read and operate the tabs a task works in (Chrome shows a bar while it is attached), the tabs and tab groups permissions to open, find and group those tabs, downloads to save files when you ask, notifications and alarms for scheduled tasks, and storage for the data described above. It needs access to all sites because you choose which sites it works on and which endpoint it talks to.

## Children

Rove is not directed at children under 13.

## Changes

Changes to this policy are listed in this file's history on GitHub. The date at the top shows the latest version.

## Contact

Questions or requests: open an issue at https://github.com/AbhiramJayasankar/rove/issues.
