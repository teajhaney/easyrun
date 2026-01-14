import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

export class WorkspaceScanner {
  // Map of AbsoluteFilePath -> Prefix
  private prefixCache: Map<string, string> = new Map();
  // Map of AbsoluteFilePath -> [list of parent files that import this file]
  private dependencyMap: Map<string, Set<string>> = new Map();
  // Map of ProjectRoot -> Global Prefix (for NestJS projects)
  private projectGlobalPrefixMap: Map<string, string> = new Map();
  // Map of ProjectRoot -> Port (from .env files)
  private projectPortMap: Map<string, number> = new Map();
  // List of all project roots
  private projectRoots: string[] = [];

  public clearCache() {
    this.prefixCache.clear();
    this.dependencyMap.clear();
    this.projectGlobalPrefixMap.clear();
    this.projectPortMap.clear();
    this.projectRoots = [];
  }

  public async scanPrefixes(
    workspaceFolder: vscode.WorkspaceFolder,
    outputChannel?: vscode.OutputChannel
  ) {
    outputChannel?.appendLine(
      `[Scanner] Scanning workspace folder: ${workspaceFolder.name}`
    );

    // Find all package.json files to identify project roots
    const packageJsonFiles = await vscode.workspace.findFiles(
      new vscode.RelativePattern(workspaceFolder, '**/package.json'),
      '**/node_modules/**'
    );

    const projectRoots = packageJsonFiles.map(f => path.dirname(f.fsPath));
    this.projectRoots = [...new Set([...this.projectRoots, ...projectRoots])];
    outputChannel?.appendLine(
      `[Scanner] Found ${projectRoots.length} project roots.`
    );

    // Parse .env files for port configuration
    for (const root of projectRoots) {
      this.parseEnvFile(root, outputChannel);
    }

    // 4. Find all potential router files (skipping common non-router files)
    const routerFiles = await vscode.workspace.findFiles(
      new vscode.RelativePattern(workspaceFolder, '**/*.{js,ts}'),
      '**/{node_modules,dist,build,test,tests,scripts,obj,bin}/**'
    );

    outputChannel?.appendLine(`[Scanner] Found ${routerFiles.length} candidate files for router mapping.`);

    for (const file of routerFiles) {
      const fsPath = file.fsPath;
      const basename = path.basename(fsPath).toLowerCase();

      // Skip common non-API files
      if (
        basename.endsWith('.d.ts') ||
        basename.endsWith('.spec.ts') ||
        basename.endsWith('.test.ts') ||
        basename.endsWith('.dto.ts') ||
        basename.endsWith('.entity.ts') ||
        basename.endsWith('.module.ts') ||
        basename.includes('.config.')
      ) {
        continue;
      }

      try {
        const projectRoot = this.findProjectRoot(fsPath, projectRoots);

        // For global prefix, only check entry files (already separated logic in parseNestGlobalPrefix)
        // Read content only for potential matches
        const content = fs.readFileSync(fsPath, 'utf8');

        // Detect NestJS global prefix (internally filters for main/app/server)
        this.parseNestGlobalPrefix(
          content,
          outputChannel,
          fsPath,
          projectRoot
        );

        // Detect Express/Router mapping
        this.parseExpressPrefixes(content, fsPath, outputChannel);
      } catch (e) {
        // Skip errors
      }
    }

    this.resolveRecursivePrefixes(outputChannel);
    outputChannel?.appendLine(
      `[Scanner] Folder scan complete. Found ${this.prefixCache.size} file mappings, ${this.projectGlobalPrefixMap.size} project global prefixes.`
    );
  }

  private findProjectRoot(
    filePath: string,
    projectRoots: string[]
  ): string | null {
    // Find the closest project root that is an ancestor of the file
    let bestMatch: string | null = null;
    for (const root of projectRoots) {
      if (
        filePath.startsWith(root + path.sep) ||
        filePath.startsWith(root + '/')
      ) {
        if (!bestMatch || root.length > bestMatch.length) {
          bestMatch = root;
        }
      }
    }
    return bestMatch;
  }

  private parseExpressPrefixes(
    content: string,
    filePath: string,
    outputChannel?: vscode.OutputChannel
  ) {
    const usePattern =
      /(?:app|router)\.use\s*\(\s*['"`]([^'"`]+)['"`]\s*,\s*([a-zA-Z0-9_]+)\s*\)/g;
    let match;
    while ((match = usePattern.exec(content)) !== null) {
      const prefix = match[1];
      const routerVar = match[2];
      const importPath = this.findImportPath(content, routerVar);
      if (importPath) {
        const absoluteRouterPath = this.resolveAbsolutePath(
          filePath,
          importPath
        );
        if (absoluteRouterPath) {
          const normalizedPrefix = '/' + prefix.replace(/^\/+|\/+$/g, '');
          this.prefixCache.set(absoluteRouterPath, normalizedPrefix);
          if (!this.dependencyMap.has(absoluteRouterPath)) {
            this.dependencyMap.set(absoluteRouterPath, new Set());
          }
          this.dependencyMap.get(absoluteRouterPath)!.add(filePath);
        }
      }
    }
  }

  private resolveRecursivePrefixes(outputChannel?: vscode.OutputChannel) {
    let changed = true;
    let iterations = 0;
    while (changed && iterations < 5) {
      changed = false;
      iterations++;
      for (const [childPath, parentPaths] of this.dependencyMap.entries()) {
        const currentPrefix = this.prefixCache.get(childPath) || '';
        for (const parentPath of parentPaths) {
          const parentPrefix = this.prefixCache.get(parentPath);
          if (parentPrefix && !currentPrefix.startsWith(parentPrefix)) {
            const newPrefix =
              '/' +
              (parentPrefix + '/' + currentPrefix)
                .replace(/^\/+|\/+$/g, '')
                .replace(/\/+/g, '/');
            if (newPrefix !== currentPrefix) {
              this.prefixCache.set(childPath, newPrefix);
              changed = true;
            }
          }
        }
      }
    }
  }

  private parseNestGlobalPrefix(
    content: string,
    outputChannel?: vscode.OutputChannel,
    filePath?: string,
    projectRoot?: string | null
  ) {
    if (!projectRoot) return;

    // Only parse main.ts/server.ts/app.ts for global prefixes
    const basename = path.basename(filePath || '');
    if (!['main.ts', 'server.ts', 'app.ts'].includes(basename)) return;

    const literalMatch = content.match(
      /\.setGlobalPrefix\s*\(\s*['"`]([^'"`]+)['"`]/i
    );
    if (literalMatch) {
      const globalPrefix = '/' + literalMatch[1].replace(/^\/+|\/+$/g, '');
      this.projectGlobalPrefixMap.set(projectRoot, globalPrefix);
      outputChannel?.appendLine(
        `[Scanner] SUCCESS: Found NestJS Global Prefix "${globalPrefix}" for project "${path.basename(
          projectRoot
        )}"`
      );
      return;
    }

    const varMatch = content.match(/\.setGlobalPrefix\s*\(\s*([a-zA-Z0-9_]+)/i);
    if (varMatch) {
      const varName = varMatch[1];
      const resolvedValue = this.resolveVariableInFile(content, varName);
      if (resolvedValue) {
        const globalPrefix = '/' + resolvedValue.replace(/^\/+|\/+$/g, '');
        this.projectGlobalPrefixMap.set(projectRoot, globalPrefix);
        outputChannel?.appendLine(
          `[Scanner] SUCCESS: Resolved dynamic prefix "${globalPrefix}" for project "${path.basename(
            projectRoot
          )}"`
        );
      }
    }
  }

  private resolveVariableInFile(
    content: string,
    varName: string
  ): string | null {
    const literalPattern = new RegExp(
      '(?:const|let|var)\\s+' + varName + '\\s*=\\s*[\'"`]([^\'"`]+)[\'"`]',
      'i'
    );
    const literalMatch = content.match(literalPattern);
    if (literalMatch) {
      let value = literalMatch[1];
      if (value.includes('${')) {
        value = value.replace(/\${([a-zA-Z0-9_]+)}/g, (m, subVar) => {
          return this.resolveVariableInFile(content, subVar) || subVar;
        });
      }
      return value;
    }

    const configMatch = content.match(
      new RegExp(
        '(?:const|let|var)\\s+' +
          varName +
          '\\s*=\\s*[^;]*configService\\.get[^;]*[\'"`][^\'"`]+[\'"`]\\s*,\\s*[\'"`]([^\'"`]+)[\'"`]',
        'i'
      )
    );
    if (configMatch) return configMatch[1];

    return null;
  }

  private findImportPath(content: string, variableName: string): string | null {
    const patterns = [
      new RegExp(
        'import\\s+' + variableName + '\\s+from\\s+[\'"`]([^\'"`]+)[\'"`]',
        'i'
      ),
      new RegExp(
        'import\\s+{[^}]*\\b' +
          variableName +
          '\\b[^}]*}\\s+from\\s+[\'"`]([^\'"`]+)[\'"`]',
        'i'
      ),
      new RegExp(
        'import\\s+\\*\\s+as\\s+' +
          variableName +
          '\\s+from\\s+[\'"`]([^\'"`]+)[\'"`]',
        'i'
      ),
      new RegExp(
        '(?:const|let|var)\\s+' +
          variableName +
          '\\s+=\\s+require\\s*\\(\\s*[\'"`]([^\'"`]+)[\'"`]\\s*\\)',
        'i'
      ),
    ];
    for (const pattern of patterns) {
      const match = content.match(pattern);
      if (match) return match[1];
    }
    return null;
  }

  private resolveAbsolutePath(
    currentFile: string,
    relativePath: string
  ): string | null {
    const dir = path.dirname(currentFile);
    let absolutePath = path.resolve(dir, relativePath);
    const tryPath = (p: string) =>
      fs.existsSync(p) && fs.lstatSync(p).isFile()
        ? vscode.Uri.file(p).fsPath
        : null;

    let res = tryPath(absolutePath);
    if (res) return res;

    for (const ext of [
      '.ts',
      '.js',
      '.tsx',
      '.jsx',
      '/index.ts',
      '/index.js',
    ]) {
      res = tryPath(absolutePath + ext);
      if (res) return res;
    }
    return null;
  }

  public getPrefixForFile(filePath: string): string | null {
    let prefix = this.prefixCache.get(filePath) || '';

    // Find the global prefix for this file's project
    let globalPrefix = '';
    for (const [projectRoot, gp] of this.projectGlobalPrefixMap.entries()) {
      if (
        filePath.startsWith(projectRoot + path.sep) ||
        filePath.startsWith(projectRoot + '/')
      ) {
        globalPrefix = gp;
        break;
      }
    }

    if (globalPrefix) {
      prefix =
        '/' +
        (globalPrefix + '/' + prefix)
          .replace(/^\/+|\/+$/g, '')
          .replace(/\/+/g, '/');
    }

    return prefix || null;
  }

  private parseEnvFile(
    projectRoot: string,
    outputChannel?: vscode.OutputChannel
  ) {
    const envPath = path.join(projectRoot, '.env');
    if (!fs.existsSync(envPath)) return;

    try {
      const content = fs.readFileSync(envPath, 'utf8');
      const portMatch = content.match(/^PORT\s*=\s*(\d+)/m);
      if (portMatch) {
        const port = parseInt(portMatch[1], 10);
        this.projectPortMap.set(projectRoot, port);
        outputChannel?.appendLine(
          `[Scanner] Found PORT=${port} for project "${path.basename(
            projectRoot
          )}"`
        );
      }
    } catch (e) {}
  }

  public getPortForFile(filePath: string): number | null {
    for (const [projectRoot, port] of this.projectPortMap.entries()) {
      if (
        filePath.startsWith(projectRoot + path.sep) ||
        filePath.startsWith(projectRoot + '/')
      ) {
        return port;
      }
    }
    return null;
  }

  public getProjectRootForFile(filePath: string): string | null {
    for (const root of this.projectRoots) {
      if (
        filePath.startsWith(root + path.sep) ||
        filePath.startsWith(root + '/')
      ) {
        return root;
      }
    }
    return null;
  }
}
