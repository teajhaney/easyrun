import * as vscode from 'vscode';
import * as cp from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import * as http from 'http';
import { RouteDefinition, UserInputs, ResponseData } from './types';

export class ServerRunner {
  private outputChannel: vscode.OutputChannel;

  constructor(outputChannel: vscode.OutputChannel) {
    this.outputChannel = outputChannel;
  }

  public async runRoute(
    route: RouteDefinition,
    inputs: UserInputs,
    workspaceFolder: vscode.WorkspaceFolder,
    forcedPort?: number,
    signal?: AbortSignal
  ): Promise<ResponseData | null> {
    const config = vscode.workspace.getConfiguration('apiRouteTester');
    const useExistingServer = config.get<boolean>('useExistingServer', false);
    const existingServerUrl = config.get<string>(
      'existingServerUrl',
      'http://localhost:3000'
    );

    if (useExistingServer) {
      // Use existing running server
      let targetUrl = existingServerUrl;
      let port: number;

      if (forcedPort) {
        // If a project-specific port is found, override the global setting
        try {
          const u = new URL(existingServerUrl);
          u.port = forcedPort.toString();
          targetUrl = u.toString().replace(/\/$/, ''); // Remove trailing slash
          port = forcedPort;
          this.outputChannel.appendLine(
            `[Info] Using project-specific port: ${port} -> ${targetUrl}`
          );
        } catch (e) {
          port = forcedPort;
          targetUrl = `http://localhost:${port}`;
        }
      } else {
        this.outputChannel.appendLine(
          `[Info] Using global existing server: ${existingServerUrl}`
        );
        const u = new URL(existingServerUrl);
        port = parseInt(u.port) || (u.protocol === 'https:' ? 443 : 80);
      }

      this.outputChannel.appendLine(
        `[Info] Testing ${route.method} ${route.path}...`
      );

      try {
        // Parse URL to get base and port
        const urlObj = new URL(targetUrl);
        return await this.sendRequest(
          port,
          route,
          inputs,
          urlObj.origin,
          signal
        );
      } catch (e: any) {
        this.outputChannel.appendLine(`[Error] Request failed: ${e.message}`);
        return {
          status: 0,
          statusText: 'Connection Error',
          time: 0,
          body: { error: e.message || 'Request failed' },
          headers: {},
        };
      }
    } else {
      // Original temp server logic
      const port = Math.floor(Math.random() * (4000 - 3000 + 1)) + 3000;
      this.outputChannel.appendLine(
        `[Info] Preparing to test ${route.method} ${route.path} on port ${port}...`
      );

      // Create a temporary bootstrapper file
      const bootstrapperPath = await this.createBootstrapper(
        route,
        port,
        workspaceFolder.uri.fsPath
      );

      // Determine command
      const isTs =
        route.match.includes('ts') ||
        fs.existsSync(path.join(workspaceFolder.uri.fsPath, 'tsconfig.json'));
      const cmd = isTs ? 'npx' : 'node';
      const args = isTs ? ['ts-node', bootstrapperPath] : [bootstrapperPath];

      this.outputChannel.appendLine(`[Exec] ${cmd} ${args.join(' ')}`);

      const p = cp.spawn(cmd, args, {
        cwd: workspaceFolder.uri.fsPath,
        env: { ...process.env, PORT: port.toString() },
      });

      p.stdout.on('data', (data: Buffer) =>
        this.outputChannel.appendLine(`[Server] ${data.toString()}`)
      );
      p.stderr.on('data', (data: Buffer) =>
        this.outputChannel.appendLine(`[Server Error] ${data.toString()}`)
      );

      // Wait a bit for server to start
      await new Promise(r => setTimeout(r, 3000));

      try {
        const response = await this.sendRequest(
          port,
          route,
          inputs,
          undefined,
          signal
        );
        return response;
      } catch (e: any) {
        this.outputChannel.appendLine(`[Error] Request failed: ${e.message}`);
        return {
          status: 0,
          statusText: 'Connection Error',
          time: 0,
          body: { error: e.message || 'Request failed' },
          headers: {},
        };
      } finally {
        p.kill();
        this.outputChannel.appendLine('[Info] Server stopped.');
      }
    }
  }

  private async createBootstrapper(
    route: RouteDefinition,
    port: number,
    cwd: string
  ): Promise<string> {
    // Detect if file is TS or JS
    const isTs = fs.existsSync(path.join(cwd, 'tsconfig.json'));
    const ext = isTs ? 'ts' : 'js';

    // We need to require the file containing the route.
    // Note: This relies on the file exporting 'app' or 'router' or being the main entry.
    // If it's just a side-effect file (e.g. require('./routes/users')), we might need to load the main entry.
    // For MVP: We assume we can load the file directly.

    // Relative path to the file from cwd
    // But the detector output implies we scan the active editor.
    // We need the file path from the editor that triggered this.
    // Wait, RouteDefinition needs `filePath`. I missed adding `filePath` to RouteDefinition in the Detector.
    // I will add it now or assume active editor. Passing it is better.
    // Let's assume we pass the file path in `route`. I'll update RouteDefinition shortly.

    // For now, generating a generic wrapper.
    // This wrapper tries to import the file.
    // If the file exports an 'app' (Function/Express), it listens.
    // If it exports a Router, it creates an app and uses it.

    const fileToLoad =
      './' +
      path
        .relative(cwd, (route as any).filePath)
        .replace(/\\/g, '/')
        .replace(/'/g, "\\'")
        .replace(/\.ts$/, '');

    const code = `
const express = require('express');
const app = express();
app.use(express.json());

const target = require('${fileToLoad}');

// Helper to find express app or router in exports
function findAppOrRouter(mod) {
    if (mod.default) mod = mod.default;
    // Check if it looks like an app or router (function with handle, use, or verbs)
    if (typeof mod === 'function' || (mod && typeof mod.use === 'function')) {
        return mod;
    }
    // Search properties
    for (const key in mod) {
        if (typeof mod[key] === 'function' || (mod[key] && typeof mod[key].use === 'function')) {
            return mod[key];
        }
    }
    return null;
}

const detected = findAppOrRouter(target);

if (detected) {
    // If it's a router, mount it
    // How to know if it's a router or app?
    // app.listen is a function on App but not Router (usually).
    if (typeof detected.listen === 'function' && detected.mountpath === '/') { 
         // It's likely an app. If it's already listening, this might fail or we double listen? 
         // We'll try to listen.
         console.log('Detected App, starting...');
         detected.listen(${port}, () => console.log('Server started on ${port}'));
    } else {
        // Assume Router
        console.log('Detected Router or Middleware, mounting to / ...');
        app.use('/', detected);
        app.listen(${port}, () => console.log('Server started on ${port}'));
    }
} else {
    console.log('Could not detect exported App or Router. Running file for side-effects...');
    // Maybe the file calls listen itself?
    // We wait.
}
`;
    const tempPath = path.join(cwd, `.temp-runner-${Date.now()}.${ext}`);
    fs.writeFileSync(tempPath, code);
    return tempPath;
  }

  private async sendRequest(
    port: number,
    route: RouteDefinition,
    inputs: UserInputs,
    baseUrl?: string,
    signal?: AbortSignal
  ): Promise<ResponseData | null> {
    let fullPath = route.path;
    // Replace params
    for (const [key, val] of Object.entries(inputs.params)) {
      fullPath = fullPath.replace(`:${key}`, val);
    }

    // Append query
    const qs = new URLSearchParams(inputs.query).toString();
    if (qs) fullPath += `?${qs}`;

    const url = baseUrl
      ? `${baseUrl}${fullPath}`
      : `http://localhost:${port}${fullPath}`;
    const method = route.method;

    const start = Date.now();
    this.outputChannel.appendLine(`[Request] ${method} ${url}`);

    // Handle multipart/form-data for file uploads
    if (
      inputs.contentType === 'multipart/form-data' &&
      inputs.files &&
      inputs.files.length > 0
    ) {
      return await this.sendMultipartRequest(
        url,
        method,
        inputs,
        start,
        signal
      );
    } else {
      // Standard JSON request
      return await this.sendJsonRequest(url, method, inputs, start, signal);
    }
  }

  private async sendJsonRequest(
    url: string,
    method: string,
    inputs: UserInputs,
    start: number,
    signal?: AbortSignal
  ): Promise<ResponseData | null> {
    const headers: any = {
      'Content-Type': 'application/json',
      ...inputs.headers,
    };

    const options: any = {
      method,
      headers,
      signal,
    };

    if (['POST', 'PUT', 'PATCH'].includes(method.toUpperCase())) {
      options.body = JSON.stringify(inputs.body);
    }

    return new Promise((resolve, reject) => {
      try {
        const req = http.request(url, options, (res: http.IncomingMessage) => {
          let data = '';
          res.on('data', (chunk: Buffer) => (data += chunk.toString()));
          res.on('end', () => {
            const duration = Date.now() - start;
            this.outputChannel.appendLine(
              `[Response] ${res.statusCode} ${res.statusMessage} (${duration}ms)`
            );
            this.outputChannel.appendLine(
              `[Headers] ${JSON.stringify(res.headers, null, 2)}`
            );

            let body: any;
            try {
              body = JSON.parse(data);
              this.outputChannel.appendLine(
                `[Body] ${JSON.stringify(body, null, 2)}`
              );
            } catch {
              body = data;
              this.outputChannel.appendLine(`[Body] ${data}`);
            }

            resolve({
              status: res.statusCode || 0,
              statusText: res.statusMessage || '',
              headers: res.headers,
              body,
              time: duration,
            });
          });
        });

        req.on('error', (e: any) => {
          if (e.name === 'AbortError' || signal?.aborted) {
            this.outputChannel.appendLine(`[Info] Request cancelled.`);
            resolve({
              status: 0,
              statusText: 'Cancelled',
              headers: {},
              body: { message: 'Request was cancelled' },
              time: Date.now() - start,
            });
            return;
          }
          this.outputChannel.appendLine(`[Error] Network error: ${e.message}`);
          resolve(null);
        });

        if (options.body) {
          req.write(options.body);
        }
        req.end();
      } catch (e: any) {
        this.outputChannel.appendLine(`[Error] Request failed: ${e.message}`);
        resolve(null);
      }
    });
  }

  private async sendMultipartRequest(
    url: string,
    method: string,
    inputs: UserInputs,
    start: number,
    signal?: AbortSignal
  ): Promise<ResponseData | null> {
    const boundary = `----WebKitFormBoundary${Date.now()}`;
    const headers: any = {
      ...inputs.headers,
      'Content-Type': `multipart/form-data; boundary=${boundary}`,
    };

    // Build multipart body as an array of buffers
    const chunks: Buffer[] = [];

    // Add text fields
    if (inputs.body && typeof inputs.body === 'object') {
      for (const [key, value] of Object.entries(inputs.body)) {
        chunks.push(Buffer.from(`--${boundary}\r\n`));
        chunks.push(
          Buffer.from(`Content-Disposition: form-data; name="${key}"\r\n\r\n`)
        );
        chunks.push(Buffer.from(`${value}\r\n`));
      }
    }

    // Add files
    if (inputs.files) {
      for (const file of inputs.files) {
        if (!fs.existsSync(file.filePath)) {
          this.outputChannel.appendLine(
            `[Error] File not found: ${file.filePath}`
          );
          continue;
        }

        const fileContent = fs.readFileSync(file.filePath);
        const fileName = path.basename(file.filePath);

        chunks.push(Buffer.from(`--${boundary}\r\n`));
        chunks.push(
          Buffer.from(
            `Content-Disposition: form-data; name="${file.fieldName}"; filename="${fileName}"\r\n`
          )
        );
        chunks.push(
          Buffer.from(`Content-Type: application/octet-stream\r\n\r\n`)
        );
        chunks.push(fileContent);
        chunks.push(Buffer.from('\r\n'));
      }
    }

    chunks.push(Buffer.from(`--${boundary}--\r\n`));

    const bodyBuffer = Buffer.concat(chunks);

    const options = {
      method,
      headers: {
        ...headers,
        'Content-Length': bodyBuffer.length,
      },
      signal,
    };

    return new Promise((resolve, reject) => {
      try {
        const req = http.request(url, options, (res: http.IncomingMessage) => {
          let data = '';
          res.on('data', (chunk: Buffer) => (data += chunk.toString()));
          res.on('end', () => {
            const duration = Date.now() - start;
            this.outputChannel.appendLine(
              `[Response] ${res.statusCode} ${res.statusMessage} (${duration}ms)`
            );
            this.outputChannel.appendLine(
              `[Headers] ${JSON.stringify(res.headers, null, 2)}`
            );

            let bodyData: any;
            try {
              bodyData = JSON.parse(data);
              this.outputChannel.appendLine(
                `[Body] ${JSON.stringify(bodyData, null, 2)}`
              );
            } catch {
              bodyData = data;
              this.outputChannel.appendLine(`[Body] ${data}`);
            }

            resolve({
              status: res.statusCode || 0,
              statusText: res.statusMessage || '',
              headers: res.headers,
              body: bodyData,
              time: duration,
            });
          });
        });

        req.on('error', (e: any) => {
          if (e.name === 'AbortError' || signal?.aborted) {
            this.outputChannel.appendLine(`[Info] Request cancelled.`);
            resolve({
              status: 0,
              statusText: 'Cancelled',
              headers: {},
              body: { message: 'Request was cancelled' },
              time: Date.now() - start,
            });
            return;
          }
          this.outputChannel.appendLine(`[Error] Network error: ${e.message}`);
          resolve(null);
        });

        req.write(bodyBuffer);
        req.end();
      } catch (e: any) {
        this.outputChannel.appendLine(`[Error] Request failed: ${e.message}`);
        resolve(null);
      }
    });
  }
}
