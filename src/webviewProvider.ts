import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';
import { ServerRunner } from './serverRunner';
import { RouteDefinition, UserInputs, ResponseData } from './types';
import { WorkspaceScanner } from './workspaceScanner';

/**
 * Controller class for the API Request UI.
 * Manages the Standalone Webview Panel (Popup UI).
 */
export class RequestPanelProvider {
  public static readonly viewType = 'apiRouteTester.requestPanel';
  private _panel?: vscode.WebviewPanel;
  private serverRunner: ServerRunner;
  private outputChannel: vscode.OutputChannel;
  private currentRoute?: RouteDefinition;
  private currentWorkspace?: vscode.WorkspaceFolder;
  private workspaceScanner?: WorkspaceScanner;
  private abortController?: AbortController;

  constructor(
    private readonly _extensionUri: vscode.Uri,
    outputChannel: vscode.OutputChannel,
    workspaceScanner?: WorkspaceScanner
  ) {
    this.outputChannel = outputChannel;
    this.serverRunner = new ServerRunner(outputChannel);
    this.workspaceScanner = workspaceScanner;
  }

  /**
   * Shows the Request UI in a central panel (beside the editor).
   */
  public showAsPanel(
    route: RouteDefinition,
    workspace: vscode.WorkspaceFolder
  ) {
    this.currentRoute = route;
    this.currentWorkspace = workspace;

    if (this._panel) {
      this._panel.reveal(vscode.ViewColumn.Beside);
    } else {
      this._panel = vscode.window.createWebviewPanel(
        'apiRouteTester.requestPanel',
        `API: ${route.method} ${route.path}`,
        vscode.ViewColumn.Beside,
        {
          enableScripts: true,
          localResourceRoots: [
            vscode.Uri.joinPath(this._extensionUri, 'src', 'webview'),
          ],
          retainContextWhenHidden: true,
        }
      );

      this._panel.onDidDispose(
        () => {
          this._panel = undefined;
        },
        null,
        []
      );

      this._setupWebview(this._panel.webview);
    }

    this.setRoute(route, workspace);
  }

  private _setupWebview(webview: vscode.Webview) {
    webview.options = {
      enableScripts: true,
      localResourceRoots: [
        vscode.Uri.joinPath(this._extensionUri, 'src', 'webview'),
      ],
    };

    webview.html = this._getHtmlForWebview(webview);

    webview.onDidReceiveMessage(async data => {
      switch (data.command) {
        case 'sendRequest':
          await this.handleSendRequest(data.data);
          break;
        case 'selectFile':
          await this.handleFileSelection(data.rowIndex);
          break;
        case 'cancelRequest':
          this.handleCancelRequest();
          break;
        case 'error':
          vscode.window.showErrorMessage(data.message);
          break;
      }
    });
  }

  public setRoute(route: RouteDefinition, workspace: vscode.WorkspaceFolder) {
    this.currentRoute = route;
    this.currentWorkspace = workspace;

    const config = vscode.workspace.getConfiguration('apiRouteTester');
    const useExistingServer = config.get<boolean>('useExistingServer', false);
    const existingServerUrl = config.get<string>(
      'existingServerUrl',
      'http://localhost:3000'
    );

    let baseUrl = useExistingServer
      ? existingServerUrl
      : 'http://localhost:3000';

    // Override with project-specific port if available
    if (this.workspaceScanner) {
      const port = this.workspaceScanner.getPortForFile(route.filePath);
      if (port) {
        baseUrl = `http://localhost:${port}`;
      }
    }

    const message = {
      command: 'setRoute',
      method: route.method,
      url: `${baseUrl}${route.path}`,
      params: {} as any,
    };

    // Extract path params
    const paramMatches = route.path.match(/:([a-zA-Z0-9_]+)/g);
    if (paramMatches) {
      paramMatches.forEach(match => {
        const paramName = match.substring(1);
        message.params[paramName] = '';
      });
    }

    if (this._panel) {
      this._panel.title = `API: ${route.method} ${route.path}`;
      this._panel.webview.postMessage(message);
    }
  }

  private async handleSendRequest(data: any) {
    if (!this.currentRoute || !this.currentWorkspace) {
      vscode.window.showErrorMessage('No route selected');
      return;
    }

    // Use params from UI (data.params) instead of parsing URL
    const uiParams = data.params || {};
    const params: { [key: string]: string } = {};
    const query: { [key: string]: string } = {};

    // Check which params belong to path vs query
    const routeParamNames = (
      this.currentRoute.path.match(/:([a-zA-Z0-9_]+)/g) || []
    ).map(p => p.substring(1));

    for (const [key, value] of Object.entries(uiParams)) {
      if (routeParamNames.includes(key)) {
        params[key] = value as string;
      } else {
        query[key] = value as string;
      }
    }

    const inputs: UserInputs = {
      params,
      query,
      body: data.body || {},
      headers: data.headers || {},
      contentType: data.contentType || 'application/json',
      files: data.files || [],
    };

    // Handle Authorization
    if (data.auth && data.auth.type !== 'none') {
      const auth = data.auth;
      if (auth.type === 'bearer' && auth.token) {
        inputs.headers['Authorization'] = `Bearer ${auth.token}`;
      } else if (auth.type === 'basic' && auth.username) {
        const credentials = Buffer.from(
          `${auth.username}:${auth.password || ''}`
        ).toString('base64');
        inputs.headers['Authorization'] = `Basic ${credentials}`;
      } else if (auth.type === 'apikey' && auth.key && auth.value) {
        if (auth.in === 'header') {
          inputs.headers[auth.key] = auth.value;
        } else {
          inputs.query[auth.key] = auth.value;
        }
      }
    }

    this.outputChannel.show(false);
    this.outputChannel.appendLine(`\n[Request] ${data.method} ${data.url}`);
    if (Object.keys(inputs.headers).length > 0) {
      this.outputChannel.appendLine(
        `Headers: ${JSON.stringify(inputs.headers, null, 2)}`
      );
    }
    if (Object.keys(inputs.query).length > 0) {
      this.outputChannel.appendLine(
        `Query: ${JSON.stringify(inputs.query, null, 2)}`
      );
    }
    if (
      Object.keys(inputs.body).length > 0 &&
      inputs.contentType === 'application/json'
    ) {
      this.outputChannel.appendLine(
        `Body: ${JSON.stringify(inputs.body, null, 2)}`
      );
    }

    try {
      // Abort any existing request
      if (this.abortController) {
        this.abortController.abort();
      }
      this.abortController = new AbortController();

      // Attempt to find a project-specific port
      const forcedPort =
        this.currentRoute && this.workspaceScanner
          ? this.workspaceScanner.getPortForFile(this.currentRoute.filePath)
          : undefined;

      const response = await this.serverRunner.runRoute(
        this.currentRoute,
        inputs,
        this.currentWorkspace,
        forcedPort || undefined,
        this.abortController.signal
      );

      const responseMessage = {
        command: 'showResponse',
        status: response?.status || 0,
        statusText: response?.statusText || 'Unknown Error',
        time: response?.time || 0,
        body: response?.body || (response?.statusText === 'Cancelled' ? null : { error: 'No response received' }),
        headers: response?.headers || {},
      };

      this.outputChannel.appendLine(
        `[Response] ${responseMessage.status} ${responseMessage.statusText} (${responseMessage.time}ms)`
      );

      if (this._panel) {
        this._panel.webview.postMessage(responseMessage);
      }
    } catch (e: any) {
      vscode.window.showErrorMessage(`Request failed: ${e.message}`);
      const errorMessage = {
        command: 'showResponse',
        status: 0,
        statusText: 'Error',
        time: 0,
        body: { error: e.message },
        headers: {},
      };
      if (this._panel) this._panel.webview.postMessage(errorMessage);
    }
  }

  private handleCancelRequest() {
    if (this.abortController) {
      this.abortController.abort();
      this.abortController = undefined;
      this.outputChannel.appendLine(
        '[Info] Request cancellation requested by user.'
      );
    }
  }

  private async handleFileSelection(rowIndex: number) {
    const fileUris = await vscode.window.showOpenDialog({
      canSelectMany: false,
      openLabel: 'Select File',
    });

    if (fileUris && fileUris.length > 0) {
      const filePath = fileUris[0].fsPath;
      const fileName = path.basename(filePath);
      const message = {
        command: 'fileSelected',
        rowIndex,
        filePath,
        fileName,
      };

      if (this._panel) this._panel.webview.postMessage(message);
    }
  }

  private _getHtmlForWebview(webview: vscode.Webview) {
    const htmlPath = vscode.Uri.joinPath(
      this._extensionUri,
      'src',
      'webview',
      'requestPanel.html'
    );
    const cssPath = vscode.Uri.joinPath(
      this._extensionUri,
      'src',
      'webview',
      'requestPanel.css'
    );
    const jsPath = vscode.Uri.joinPath(
      this._extensionUri,
      'src',
      'webview',
      'requestPanel.js'
    );

    const cssUri = webview.asWebviewUri(cssPath);
    const jsUri = webview.asWebviewUri(jsPath);
    const nonce = this.getNonce();

    let html = fs.readFileSync(htmlPath.fsPath, 'utf8');
    
    // Inject CSP
    const csp = `<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src ${webview.cspSource}; script-src 'nonce-${nonce}';">`;
    html = html.replace('<head>', `<head>\n    ${csp}`);
    
    // Replace links and inject nonce
    html = html.replace('requestPanel.css', cssUri.toString());
    html = html.replace('<script src="requestPanel.js"></script>', `<script nonce="${nonce}" src="${jsUri}"></script>`);

    return html;
  }

  private getNonce() {
    let text = '';
    const possible = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
    for (let i = 0; i < 32; i++) {
        text += possible.charAt(Math.floor(Math.random() * possible.length));
    }
    return text;
  }
}
