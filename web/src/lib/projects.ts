// Project registry client: the Projects sidebar's only data source. Every
// route needs the principal credential (shared-token bearer or identity
// cookie); reads and the add carry writeHeaders, the bodyless DELETE carries
// authHeaders so no Content-Type reaches Fastify's JSON parser. Reads
// reconnect like task reads.
import { authHeaders, requestJson, withReconnect, writeHeaders } from './api';

export interface RegisteredProject {
  id: number;
  name: string;
  path: string;
}

export interface ProjectCandidate {
  name: string;
  path: string;
}

export const fetchProjects = async (): Promise<RegisteredProject[]> =>
  withReconnect(() =>
    requestJson<RegisteredProject[]>('/api/projects', { headers: writeHeaders() }),
  );

export const fetchAvailableProjects = async (): Promise<ProjectCandidate[]> =>
  withReconnect(() =>
    requestJson<ProjectCandidate[]>('/api/projects/available', { headers: writeHeaders() }),
  );

export const addProject = async (body: ProjectCandidate): Promise<RegisteredProject> =>
  withReconnect(() =>
    requestJson<RegisteredProject>('/api/projects', {
      method: 'POST',
      headers: writeHeaders(),
      body: JSON.stringify(body),
    }),
  );

export const removeProject = async (id: number): Promise<void> =>
  withReconnect(() =>
    requestJson<void>(`/api/projects/${id}`, { method: 'DELETE', headers: authHeaders() }),
  );
