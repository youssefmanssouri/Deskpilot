import { describe, it, expect } from 'vitest';
import { formatCpuPercent, sortProcesses } from '../ProcessMonitor';
import type { ProcessDto } from '../../lib/ipc';

const proc = (pid: number, name: string, cpuPercentTenths: number | null, cpuTimeMs: number | null = 0): ProcessDto => ({
  id: `v1:${pid}:abc`,
  pid,
  parentPid: 0,
  name,
  executablePath: null,
  createdAt: null,
  workingSetBytes: null,
  cpuTimeMs,
  cpuPercentTenths,
  sessionId: null,
  status: 'full',
});

describe('formatCpuPercent', () => {
  it('formats tenths of a percent with one decimal', () => {
    expect(formatCpuPercent(0)).toBe('0.0 %');
    expect(formatCpuPercent(1)).toBe('0.1 %');
    expect(formatCpuPercent(125)).toBe('12.5 %');
    expect(formatCpuPercent(1000)).toBe('100.0 %');
  });

  it('shows a dash until a value is known, and clamps bad input', () => {
    expect(formatCpuPercent(null)).toBe('—');
    expect(formatCpuPercent(undefined)).toBe('—');
    expect(formatCpuPercent(Number.NaN)).toBe('—');
    expect(formatCpuPercent(5000)).toBe('100.0 %');
    expect(formatCpuPercent(-3)).toBe('0.0 %');
  });
});

describe('sorting by current CPU', () => {
  const list = [proc(1, 'idle.exe', 0), proc(2, 'busy.exe', 450), proc(3, 'new.exe', null), proc(4, 'mid.exe', 30)];

  it('sorts busiest first, unknown values last', () => {
    expect(sortProcesses(list, 'cpuNow', 'desc').map((p) => p.pid)).toEqual([2, 4, 1, 3]);
  });

  it('keeps total CPU time sorting independent', () => {
    const totals = [proc(1, 'a.exe', 900, 10), proc(2, 'b.exe', 0, 99_000)];
    expect(sortProcesses(totals, 'cpu', 'desc').map((p) => p.pid)).toEqual([2, 1]);
  });
});
