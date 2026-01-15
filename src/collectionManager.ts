import { RequestState } from './types';

export class CollectionManager {
  private collections: Map<string, RequestState[]> = new Map();
  private activeRequestIds: Map<string, string> = new Map(); // projectRoot -> activeRequestId

  public getCollection(projectRoot: string): RequestState[] {
    return this.collections.get(projectRoot) || [];
  }

  public addRequest(projectRoot: string, request: RequestState) {
    const collection = this.getCollection(projectRoot);
    // Avoid duplicates for the exact same route if not modified? 
    // Actually, let's keep it simple: always add if it's a new 'Run' trigger, 
    // but maybe check if the exact same ID exists.
    const index = collection.findIndex(r => r.id === request.id);
    if (index >= 0) {
      collection[index] = request;
    } else {
      collection.push(request);
    }
    this.collections.set(projectRoot, collection);
    this.activeRequestIds.set(projectRoot, request.id);
  }

  public updateRequest(projectRoot: string, requestId: string, updates: Partial<RequestState>) {
    const collection = this.getCollection(projectRoot);
    const index = collection.findIndex(r => r.id === requestId);
    if (index >= 0) {
      collection[index] = { ...collection[index], ...updates };
      this.collections.set(projectRoot, collection);
    }
  }

  public deleteRequest(projectRoot: string, requestId: string) {
    const collection = this.getCollection(projectRoot);
    const newCollection = collection.filter(r => r.id !== requestId);
    this.collections.set(projectRoot, newCollection);
    
    if (this.activeRequestIds.get(projectRoot) === requestId) {
      this.activeRequestIds.delete(projectRoot);
    }
  }

  public getActiveRequestId(projectRoot: string): string | undefined {
    return this.activeRequestIds.get(projectRoot);
  }

  public setActiveRequest(projectRoot: string, requestId: string) {
    this.activeRequestIds.set(projectRoot, requestId);
  }
}
