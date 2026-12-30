import { invoke, type InvokeOptions } from '@tauri-apps/api/core';
import { IpcError } from './errors';

/**
 * Type-safe wrapper around Tauri's `invoke` API.
 *
 * Catches IPC rejections, deserializes them into typed `IpcError` instances,
 * and ensures components do not leak raw IPC promises or unhandled exceptions.
 */
export async function invokeSafe<T>(command: string, args?: Record<string, unknown> | Uint8Array, options?: InvokeOptions): Promise<T> {
  try {
    return await (options ? invoke<T>(command, args, options) : invoke<T>(command, args));
  } catch (error) {
    throw IpcError.fromResponse(error);
  }
}

