import { upload } from '@vercel/blob/client';
import { createMapSync } from './mapSync.js';

export const API_BASE_URL =
  import.meta.env.VITE_API_URL ||
  (import.meta.env.PROD ? '/api' : 'http://localhost:5000/api');

const defaultFetchOptions = {
  credentials: 'include', // Automatically send cookies
};

// Auth API calls
export const authAPI = {
  register: async (email, password) => {
    const res = await fetch(`${API_BASE_URL}/auth/register`, {
      ...defaultFetchOptions,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  },

  login: async (email, password) => {
    const res = await fetch(`${API_BASE_URL}/auth/login`, {
      ...defaultFetchOptions,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  },

  logout: async () => {
    const res = await fetch(`${API_BASE_URL}/auth/logout`, {
      ...defaultFetchOptions,
      method: 'POST',
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  },

  forgotPassword: async (email) => {
    const res = await fetch(`${API_BASE_URL}/auth/forgot-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  },

  resetPassword: async (token, password) => {
    const res = await fetch(`${API_BASE_URL}/auth/reset-password`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, password }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  },

  getMe: async () => {
    const res = await fetch(`${API_BASE_URL}/auth/me`, {
      ...defaultFetchOptions,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  },
};

// Maps API calls
const mapSync = createMapSync(async (method, body) => {
  const res = await fetch(`${API_BASE_URL}/maps`, {
    ...defaultFetchOptions,
    method,
    ...(body && {
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }),
  });
  return { status: res.status, data: await res.json() };
});

export const mapsAPI = {
  getMap: mapSync.getMap,

  // Called when a save is refused because the map changed elsewhere.
  onConflict: mapSync.setConflictHandler,

  getGlobalMap: async () => {
    const res = await fetch(`${API_BASE_URL}/maps/global`);
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  },

  saveMap: mapSync.saveMap,
};

// Files API calls
export const filesAPI = {
  uploadFile: async (file, nodeId, onProgress) => {
    // Upload bytes straight to Vercel Blob (bypasses the 4.5MB function limit).
    const blob = await upload(file.name, file, {
      access: 'public',
      contentType: file.type || 'application/octet-stream',
      handleUploadUrl: `${API_BASE_URL}/files/upload`,
      clientPayload: JSON.stringify({ nodeId, size: file.size }),
      onUploadProgress: (e) => {
        if (onProgress) onProgress(Math.round(e.percentage));
      },
    });

    // Persist metadata and get back the DB row.
    const res = await fetch(`${API_BASE_URL}/files/complete`, {
      ...defaultFetchOptions,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        nodeId,
        url: blob.url,
        pathname: blob.pathname,
        size: file.size,
        contentType: file.type || 'application/octet-stream',
        originalName: file.name,
      }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error || 'Upload failed');
    return data;
  },

  getFiles: async (nodeId) => {
    const res = await fetch(`${API_BASE_URL}/files/node/${nodeId}`, {
      ...defaultFetchOptions,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  },

  renameFile: async (fileId, newName) => {
    const res = await fetch(`${API_BASE_URL}/files/${fileId}/rename`, {
      ...defaultFetchOptions,
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ newName }),
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  },

  deleteFile: async (fileId, { keepalive = false } = {}) => {
    const res = await fetch(`${API_BASE_URL}/files/${fileId}`, {
      ...defaultFetchOptions,
      method: 'DELETE',
      keepalive,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  },

  getStorageUsage: async () => {
    const res = await fetch(`${API_BASE_URL}/files/storage/usage`, {
      ...defaultFetchOptions,
    });
    const data = await res.json();
    if (!res.ok) throw new Error(data.error);
    return data;
  },
};
