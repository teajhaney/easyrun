import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

export class WorkspaceScanner {
  // Map of AbsoluteFilePath -> Prefix
  private prefixCache: Map<string, string> = new Map();
  // Map of AbsoluteFilePath -> [list of child routers imported in this file]
  private dependencyMap: Map<string, Set<string>> = new Map();

  /**
   * Scans the workspace to find global prefixes for router files.
   */
  public async scanPrefixes(workspaceFolder: vscode.WorkspaceFolder, outputChannel?: vscode.OutputChannel) {
    this.prefixCache.clear();
    this.dependencyMap.clear();
    
    outputChannel?.appendLine(`[Scanner] Scanning workspace: ${workspaceFolder.name}`);

    const files = await vscode.workspace.findFiles(
      new vscode.RelativePattern(workspaceFolder, '**/*.{js,ts}'),
      '**/node_modules/**'
    );

    // First pass: Build raw mappings and dependency tree
    for (const file of files) {
      try {
        const content = fs.readFileSync(file.fsPath, 'utf8');
        
        // Detect NestJS Style Global Prefix
        this.parseNestGlobalPrefix(content, outputChannel);
        
        // Detect Express/Router mapping: app.use('/path', router)
        this.parseExpressPrefixes(content, file.fsPath, outputChannel);
      } catch (e) {
        // Skip unreadable files
      }
    }

    // Second pass: Calculate recursive prefixes
    this.resolveRecursivePrefixes(outputChannel);
    
    outputChannel?.appendLine(`[Scanner] Scan complete. Found ${this.prefixCache.size} unique prefix mappings.`);
  }

  private parseExpressPrefixes(content: string, filePath: string, outputChannel?: vscode.OutputChannel) {
    // This regex looks for: app.use('/prefix', routerVar) or router.use('/prefix', routerVar)
    const usePattern = /(?:app|router)\.use\s*\(\s*['"`]([^'"`]+)['"`]\s*,\s*([a-zA-Z0-9_]+)\s*\)/g;
    let match;
    
    while ((match = usePattern.exec(content)) !== null) {
      const prefix = match[1];
      const routerVar = match[2];

      const importPath = this.findImportPath(content, routerVar);
      if (importPath) {
        const absoluteRouterPath = this.resolveAbsolutePath(filePath, importPath);
        if (absoluteRouterPath) {
          const normalizedPrefix = '/' + prefix.replace(/^\/+|\/+$/g, '');
          
          // Store the direct prefix found in this file for that router
          this.prefixCache.set(absoluteRouterPath, normalizedPrefix);

          // Track that this file (filePath) is a parent of absoluteRouterPath
          if (!this.dependencyMap.has(absoluteRouterPath)) {
            this.dependencyMap.set(absoluteRouterPath, new Set());
          }
          this.dependencyMap.get(absoluteRouterPath)!.add(filePath);

          outputChannel?.appendLine(`[Scanner] Detected: ${path.basename(filePath)} --(${normalizedPrefix})--> ${path.basename(absoluteRouterPath)}`);
        }
      }
    }
  }

  private resolveRecursivePrefixes(outputChannel?: vscode.OutputChannel) {
    // We use a simple propagation strategy. 
    // Since most API trees are small, we can just iterate.
    let changed = true;
    let iterations = 0;
    const maxIterations = 5; // Support up to 5 levels of nesting

    while (changed && iterations < maxIterations) {
      changed = false;
      iterations++;

      for (const [childPath, parentPaths] of this.dependencyMap.entries()) {
        const currentPrefix = this.prefixCache.get(childPath) || '';
        
        for (const parentPath of parentPaths) {
          const parentPrefix = this.prefixCache.get(parentPath);
          if (parentPrefix && !currentPrefix.startsWith(parentPrefix)) {
            const newPrefix = '/' + (parentPrefix + '/' + currentPrefix).replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
            if (newPrefix !== currentPrefix) {
              this.prefixCache.set(childPath, newPrefix);
              changed = true;
              outputChannel?.appendLine(`[Scanner] Expanded prefix for ${path.basename(childPath)} to "${newPrefix}" via parent ${path.basename(parentPath)}`);
            }
          }
        }
      }
    }
  }

  private parseNestGlobalPrefix(content: string, outputChannel?: vscode.OutputChannel) {
    const nestGlobalPattern = /\.setGlobalPrefix\s*\(\s*['"`]([^'"`]+)['"`]\s*\)/i;
    const match = content.match(nestGlobalPattern);
    if (match) {
        const globalPrefix = '/' + match[1].replace(/^\/+|\/+$/g, '');
        this.prefixCache.set('NEST_GLOBAL_PREFIX', globalPrefix);
        outputChannel?.appendLine(`[Scanner] Found NestJS Global Prefix: "${globalPrefix}"`);
    }
  }

  private findImportPath(content: string, variableName: string): string | null {
    const patterns = [
      // import authRoutes from './auth'
      new RegExp(`import\\s+${variableName}\\s+from\\s+['"\`]([^'"\`]+)['"\`]`, 'i'),
      // import { authRoutes } from './auth'
      new RegExp(`import\\s+{[^}]*\\b${variableName}\\b[^}]*}\\s+from\\s+['"\`]([^'"\`]+)['"\`]`, 'i'),
      // import * as authRoutes from './auth'
      new RegExp(`import\\s+\\*\\s+as\\s+${variableName}\\s+from\\s+['"\`]([^'"\`]+)['"\`]`, 'i'),
      // const authRoutes = require('./auth')
      new RegExp(`(?:const|let|var)\\s+${variableName}\\s+=\\s+require\\s*\\(\\s*['"\`]([^'"\`]+)['"\`]\\s*\\)`, 'i')
    ];

    for (const pattern of patterns) {
      const match = content.match(pattern);
      if (match) return match[1];
    }

    return null;
  }

  private resolveAbsolutePath(currentFile: string, relativePath: string): string | null {
    const dir = path.dirname(currentFile);
    let absolutePath = path.resolve(dir, relativePath);

    const tryPath = (p: string) => {
      if (fs.existsSync(p) && fs.lstatSync(p).isFile()) {
        return vscode.Uri.file(p).fsPath; // Normalize via VS Code Uri
      }
      return null;
    };

    let resolved = tryPath(absolutePath);
    if (resolved) return resolved;

    // Try common extensions
    const extensions = ['.ts', '.js', '.tsx', '.jsx', '/index.ts', '/index.js'];
    for (const ext of extensions) {
      resolved = tryPath(absolutePath + ext);
      if (resolved) return resolved;
    }

    return null;
  }


  public getPrefixForFile(filePath: string): string | null {
    let prefix = this.prefixCache.get(filePath) || '';
    const globalPrefix = this.prefixCache.get('NEST_GLOBAL_PREFIX') || '';
    
    if (globalPrefix) {
        prefix = '/' + (globalPrefix + '/' + prefix).replace(/^\/+|\/+$/g, '').replace(/\/+/g, '/');
    }
    
    return prefix || null;
  }
}
