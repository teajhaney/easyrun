# Easy Run 🚀

Quickly test and debug your API routes directly from your code with a single click. No more context switching to external API clients.

## Features

- **Postman-like UI**: A full-featured Request Panel pops up right in your editor.
- **Auto-Detection**: Scans your Express or NestJS files for route definitions.
- **One-Click Testing**: "Run" CodeLens appears above routes.
- **Smart Param Detection**: Automatically detects path parameters (like `:userId`) and pre-fills them in the UI.
- **Binary-Safe File Uploads**: Properly handles multipart/form-data for image and file uploads.
- **Use Existing Server**: Connect to your already running local server or use our intelligent temp-server runner.


## Usage

1. Open a JavaScript or TypeScript file containing an Express or NestJS route.
2. Click the "Run" button above the route.
3. Follow the smart prompts (only for inputs the route needs).
4. View the results in the "API Route Tester" output channel.

## Extension Settings

This extension contributes the following settings:

* `apiRouteTester.enableDetection`: Enable/disable route detection.
* `apiRouteTester.portRangeStart`: Starting port for the temporary server.
