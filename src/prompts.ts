import * as vscode from 'vscode';
import { UserInputs } from './types';

export class PromptManager {
    public async collectInputs(method: string, path: string): Promise<UserInputs | undefined> {
        const inputs: UserInputs = {
            params: {},
            query: {},
            body: {},
            headers: {},
            contentType: 'application/json'
        };

        // 1. Path Params (e.g., /users/:id) - Only if route has params
        const paramMatches = path.match(/:([a-zA-Z0-9_]+)/g);
        if (paramMatches) {
            for (const match of paramMatches) {
                const paramName = match.substring(1); // remove ':'
                const value = await vscode.window.showInputBox({
                    prompt: `Path param "${paramName}"`,
                    placeHolder: `Enter value for ${paramName}`
                });
                if (value === undefined) return undefined; // Cancelled
                inputs.params[paramName] = value;
            }
        }

        // 2. Request Body - Only for POST/PUT/PATCH, with smart defaults
        if (['POST', 'PUT', 'PATCH'].includes(method.toUpperCase())) {
            const bodyType = await vscode.window.showQuickPick(
                ['JSON Body', 'File Upload (multipart)', 'Empty Body'],
                { 
                    placeHolder: 'Request body type',
                    title: `${method} ${path}`
                }
            );
            if (bodyType === undefined) return undefined;

            if (bodyType === 'JSON Body') {
                const bodyStr = await vscode.window.showInputBox({
                    prompt: 'JSON Body',
                    value: '{}',
                    validateInput: (text: string) => {
                        try {
                            JSON.parse(text);
                            return null; // Valid
                        } catch (e) {
                            return 'Invalid JSON';
                        }
                    }
                });
                if (bodyStr === undefined) return undefined;
                inputs.body = JSON.parse(bodyStr);
                inputs.contentType = 'application/json';
            } else if (bodyType === 'File Upload (multipart)') {
                // File upload support
                inputs.contentType = 'multipart/form-data';
                inputs.files = [];

                let addMoreFiles = true;
                while (addMoreFiles) {
                    const fieldName = await vscode.window.showInputBox({
                        prompt: 'File field name',
                        placeHolder: 'e.g., file, avatar, document'
                    });
                    if (!fieldName) break;

                    const fileUris = await vscode.window.showOpenDialog({
                        canSelectMany: false,
                        openLabel: 'Select File',
                        title: `Select file for "${fieldName}"`
                    });
                    if (!fileUris || fileUris.length === 0) break;

                    inputs.files.push({
                        fieldName,
                        filePath: fileUris[0].fsPath
                    });

                    const addMore = await vscode.window.showQuickPick(['Add Another File', 'Continue'], {
                        placeHolder: 'Add more files?'
                    });
                    addMoreFiles = addMore === 'Add Another File';
                }

                // Also collect form fields
                const addFormFields = await vscode.window.showQuickPick(['Add Form Fields', 'Skip'], {
                    placeHolder: 'Add text form fields?'
                });
                if (addFormFields === 'Add Form Fields') {
                    const formData = await vscode.window.showInputBox({
                        prompt: 'Form fields (JSON)',
                        value: '{}',
                        validateInput: (text: string) => {
                            try {
                                JSON.parse(text);
                                return null;
                            } catch (e) {
                                return 'Invalid JSON';
                            }
                        }
                    });
                    if (formData) {
                        inputs.body = JSON.parse(formData);
                    }
                }
            }
        }

        // 3. Optional: Query Params & Headers
        const addOptional = await vscode.window.showQuickPick(
            ['Skip', 'Add Query/Headers'],
            { 
                placeHolder: 'Add query parameters or headers? (optional)',
                title: `${method} ${path}`
            }
        );
        if (addOptional === undefined) return undefined;

        if (addOptional === 'Add Query/Headers') {
            // Query params
            const queryString = await vscode.window.showInputBox({
                prompt: 'Query parameters (optional)',
                placeHolder: 'key=value&limit=10 (or leave empty)'
            });
            if (queryString === undefined) return undefined;
            if (queryString) {
                const parts = queryString.split('&');
                for (const part of parts) {
                    const [key, val] = part.split('=');
                    if (key) inputs.query[key.trim()] = val ? val.trim() : '';
                }
            }

            // Headers
            const headersJson = await vscode.window.showInputBox({
                prompt: 'Headers (optional)',
                placeHolder: '{"Authorization": "Bearer token", "X-Custom": "value"}',
                validateInput: (text: string) => {
                    if (!text) return null;
                    try {
                        JSON.parse(text);
                        return null;
                    } catch (e) {
                        return 'Invalid JSON';
                    }
                }
            });
            if (headersJson === undefined) return undefined;
            if (headersJson) {
                const parsed = JSON.parse(headersJson);
                Object.assign(inputs.headers, parsed);
            }
        }

        return inputs;
    }
}
