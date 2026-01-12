import * as vscode from 'vscode';
import { RouteDefinition } from './types';

export class RouteDetector {
  // Regex for Express: app.get('/path', ...) or router.post('/path', ...)
  // Group 1: method (get, post, etc.)
    private expressPatterns = [
        /(?:app|router)\.(get|post|put|patch|delete)\s*\(\s*['"`]([^'"`]+)['"`]/gi,
    ];

    private nestPatterns = [
        /@(Get|Post|Put|Patch|Delete)\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/gi,
        /@(Get|Post|Put|Patch|Delete)\s*\(\s*\)/gi, // No path specified
    ];

    public detectRoutes(document: vscode.TextDocument, globalPrefix?: string): RouteDefinition[] {
        const text = document.getText();
        const routes: RouteDefinition[] = [];

        // Normalize global prefix
        const config = vscode.workspace.getConfiguration('apiRouteTester');
        const manualPrefix = config.get<string>('manualGlobalPrefix', '');
        
        let normalizedGlobal = globalPrefix ? '/' + globalPrefix.replace(/^\/+|\/+$/g, '') : '';
        
        if (manualPrefix) {
            const normalizedManual = '/' + manualPrefix.replace(/^\/+|\/+$/g, '');
            // Manual prefix takes precedence or combines? Usually it's an override.
            normalizedGlobal = normalizedManual;
        }


        // Detect NestJS controller prefix
        let controllerPrefix = '';
        const controllerMatch = text.match(/@Controller\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/i);
        if (controllerMatch) {
            controllerPrefix = '/' + controllerMatch[1].replace(/^\/+|\/+$/g, '');
        }

        // Express routes
        for (const pattern of this.expressPatterns) {
            let match;
            while ((match = pattern.exec(text)) !== null) {
                const method = match[1].toUpperCase();
                let path = match[2];
                
                // Prepend global prefix for Express
                if (normalizedGlobal) {
                    path = normalizedGlobal + '/' + path.replace(/^\/+/, '');
                }

                const line = document.positionAt(match.index).line;
                routes.push({
                    method,
                    path,
                    line,
                    match: match[0],
                    filePath: document.uri.fsPath,
                });
            }
        }

        // NestJS routes
        for (const pattern of this.nestPatterns) {
            let match;
            while ((match = pattern.exec(text)) !== null) {
                const method = match[1].toUpperCase();
                let path = match[2] || '/';
                
                // Combine prefixes: Global -> Controller -> Local
                let combinedPrefix = normalizedGlobal;
                if (controllerPrefix) {
                    combinedPrefix = (combinedPrefix ? combinedPrefix : '') + controllerPrefix;
                }

                if (combinedPrefix) {
                    if (path === '/') {
                        path = combinedPrefix;
                    } else {
                        path = combinedPrefix + '/' + path.replace(/^\/+/, '');
                    }
                }
                
                const line = document.positionAt(match.index).line;
                routes.push({
                    method,
                    path,
                    line,
                    match: match[0],
                    filePath: document.uri.fsPath,
                });
            }
        }

        return routes;
    }
}
