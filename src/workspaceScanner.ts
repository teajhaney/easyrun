import * as vscode from 'vscode';
import * as path from 'path';
import * as fs from 'fs';

export class WorkspaceScanner {
  private prefixCache: Map<string, string> = new Map();
  private dependencyMap: Map<string, Set<string>> = new Map();

  public clearCache() {
    this.prefixCache.clear();
    this.dependencyMap.clear();
  }

  public async scanPrefixes(
    workspaceFolder: vscode.WorkspaceFolder,
    outputChannel?: vscode.OutputChannel
  ) {
    outputChannel?.appendLine(
      `[Scanner] Scanning workspace folder: ${workspaceFolder.name}`
    );

    const entryFiles = await vscode.workspace.findFiles(
      new vscode.RelativePattern(workspaceFolder, '**/{main,server,app}.ts'),
      '**/node_modules/**'
    );

    const allFiles = await vscode.workspace.findFiles(
      new vscode.RelativePattern(workspaceFolder, '**/*.{js,ts}'),
      '**/node_modules/**'
    );

    const files = [...new Set([...entryFiles, ...allFiles])];

    for (const file of files) {
      try {
        const content = fs.readFileSync(file.fsPath, 'utf8');
        this.parseNestGlobalPrefix(content, outputChannel, file.fsPath);
        this.parseExpressPrefixes(content, file.fsPath, outputChannel);
      } catch (e) {}
    }

    this.resolveRecursivePrefixes(outputChannel);
    outputChannel?.appendLine(
      `[Scanner] Folder scan complete for "${workspaceFolder.name}". Found ${this.prefixCache.size} unique mappings.`
    );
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
    filePath?: string
  ) {
    const literalMatch = content.match(
      /\.setGlobalPrefix\s*\(\s*['"`]([^'"`]+)['"`]/i
    );
    if (literalMatch) {
      const globalPrefix = '/' + literalMatch[1].replace(/^\/+|\/+$/g, '');
      this.prefixCache.set('NEST_GLOBAL_PREFIX', globalPrefix);
      outputChannel?.appendLine(
        `[Scanner] SUCCESS: Found NestJS Global Prefix "${globalPrefix}" in ${path.basename(
          filePath!
        )}`
      );
      return;
    }

    const varMatch = content.match(/\.setGlobalPrefix\s*\(\s*([a-zA-Z0-9_]+)/i);
    if (varMatch) {
      const varName = varMatch[1];
      const resolvedValue = this.resolveVariableInFile(content, varName);
      if (resolvedValue) {
        const globalPrefix = '/' + resolvedValue.replace(/^\/+|\/+$/g, '');
        this.prefixCache.set('NEST_GLOBAL_PREFIX', globalPrefix);
        outputChannel?.appendLine(
          `[Scanner] SUCCESS: Resolved dynamic prefix "${globalPrefix}" from variable "${varName}"`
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
    const globalPrefix = this.prefixCache.get('NEST_GLOBAL_PREFIX') || '';
    if (globalPrefix) {
      prefix =
        '/' +
        (globalPrefix + '/' + prefix)
          .replace(/^\/+|\/+$/g, '')
          .replace(/\/+/g, '/');
    }
    return prefix || null;
  }
}
