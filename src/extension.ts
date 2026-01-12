import * as vscode from 'vscode';
import { ApiRouteCodeLensProvider } from './codeLensProvider';
import { PromptManager } from './prompts';
import { ServerRunner } from './serverRunner';
import { RouteDefinition } from './types';
import { RequestPanelProvider } from './webviewProvider';
import { WorkspaceScanner } from './workspaceScanner';


export function activate(context: vscode.ExtensionContext) {
    console.log('API Route Tester is now active!');

    const outputChannel = vscode.window.createOutputChannel('Easy Run');
    const serverRunner = new ServerRunner(outputChannel);
    const promptManager = new PromptManager();
    const workspaceScanner = new WorkspaceScanner();
    const codeLensProvider = new ApiRouteCodeLensProvider(workspaceScanner);


    // Initialize Request UI Manager (Webview Panel)
    const webviewProvider = new RequestPanelProvider(context.extensionUri, outputChannel);

    // Initial workspace scan for prefixes
    const workspaceFolders = vscode.workspace.workspaceFolders;
    if (workspaceFolders) {
        workspaceScanner.scanPrefixes(workspaceFolders[0], outputChannel).then(() => {
            codeLensProvider.refresh();
        });
    }

    // Rescan when files change
    context.subscriptions.push(
        vscode.workspace.onDidSaveTextDocument(async (doc) => {
            if (workspaceFolders) {
                await workspaceScanner.scanPrefixes(workspaceFolders[0], outputChannel);
                codeLensProvider.refresh();
            }
        })
    );



    context.subscriptions.push(
        vscode.languages.registerCodeLensProvider(
            [{ language: 'javascript' }, { language: 'typescript' }],
            codeLensProvider
        )
    );

    context.subscriptions.push(
        vscode.commands.registerCommand('apiRouteTester.testRoute', async (route: RouteDefinition) => {
            try {
                const workspaceFolder = vscode.workspace.getWorkspaceFolder(vscode.Uri.file(route.filePath));
                if (!workspaceFolder) {
                    vscode.window.showErrorMessage('File must be part of a workspace to run.');
                    return;
                }

                // Show webview panel with route pre-filled
                webviewProvider.showAsPanel(route, workspaceFolder);

            } catch (e: any) {
                vscode.window.showErrorMessage(`Error running route: ${e.message}`);
                outputChannel.appendLine(`[Error] ${e.stack}`);
            }
        })
    );
}

export function deactivate() {}
