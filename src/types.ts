export interface RouteDefinition {
    method: string;
    path: string;
    line: number; // 0-indexed
    match: string; // The full match string for debugging/display
    filePath: string;
}

export interface UserInputs {
    params: { [key: string]: string };
    query: { [key: string]: string };
    body: any;
    headers: { [key: string]: string };
    files?: { fieldName: string; filePath: string }[];
    contentType?: 'application/json' | 'multipart/form-data';
}

export interface ResponseData {
    status: number;
    statusText: string;
    headers: any;
    body: any;
    time: number;
}
