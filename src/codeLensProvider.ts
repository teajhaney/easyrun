import * as vscode from 'vscode';
import { RouteDetector } from './routeDetector';
import { RouteDefinition } from './types';
import { WorkspaceScanner } from './workspaceScanner';

export class ApiRouteCodeLensProvider implements vscode.CodeLensProvider {
  private detector: RouteDetector;
  private _onDidChangeCodeLenses: vscode.EventEmitter<void> =
    new vscode.EventEmitter<void>();
  public readonly onDidChangeCodeLenses: vscode.Event<void> =
    this._onDidChangeCodeLenses.event;

  constructor(private workspaceScanner?: WorkspaceScanner) {
    this.detector = new RouteDetector();
    // Refresh when configuration changes
    vscode.workspace.onDidChangeConfiguration(() => {
      this._onDidChangeCodeLenses.fire();
    });
  }

  public refresh(): void {
    this._onDidChangeCodeLenses.fire();
  }

  public provideCodeLenses(
    document: vscode.TextDocument,
    token: vscode.CancellationToken
  ): vscode.CodeLens[] | Thenable<vscode.CodeLens[]> {
    const prefix =
      this.workspaceScanner?.getPrefixForFile(document.uri.fsPath) || undefined;
    const routes = this.detector.detectRoutes(document, prefix);
    return routes.map((route: RouteDefinition) => {
      const range = new vscode.Range(route.line, 0, route.line, 0);
      const command: vscode.Command = {
        title: `▶ Run Route: ${route.method} ${route.path}`,
        command: 'apiRouteTester.testRoute',
        arguments: [route],
      };
      return new vscode.CodeLens(range, command);
    });
  }
}
