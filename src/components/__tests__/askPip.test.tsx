// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearChat } from '../../lib/askPip';
import { deskpilotApi } from '../../lib/ipc';
import { AskPipView } from '../AskPipView';

const ask = async (text: string) => {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: text } });
  await act(async () => void fireEvent.click(screen.getByRole('button', { name: 'Ask' })));
};

describe('Ask Pip', () => {
  const online = vi.spyOn(deskpilotApi, 'askPip');
  beforeEach(() => void online.mockReset());
  afterEach(() => {
    cleanup();
    act(clearChat);
  });

  it('answers from the guide without sending anything, and opens the page', async () => {
    const onShow = vi.fn();
    render(<AskPipView isOnline={false} onShow={onShow} />);
    expect(screen.getByText(/Nothing is sent/)).toBeTruthy();
    await ask('how do i free up space?');
    expect(screen.getByText(/go to the Recycle Bin/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Open Files' }));
    expect(onShow).toHaveBeenCalledWith('files');
    expect(online).not.toHaveBeenCalled();
  });

  it('says so when the guide has no answer', async () => {
    render(<AskPipView isOnline={false} onShow={() => {}} />);
    await ask('what is the weather in paris');
    expect(screen.getByText(/I don’t find that/)).toBeTruthy();
  });

  it('asks online with the last messages when that is on', async () => {
    online.mockResolvedValue({ answer: 'No, never.', view: 'security' });
    render(<AskPipView isOnline onShow={() => {}} />);
    await ask('Is it dangerous?');
    await ask('Sure?');
    expect(online.mock.calls[1]).toEqual(['Sure?', [{ role: 'user', text: 'Is it dangerous?' }, { role: 'assistant', text: 'No, never.' }], 'en']);
    expect(screen.getAllByRole('button', { name: 'Open Security' })).toHaveLength(2);
  });

  it('uses the guide when it cannot go online', async () => {
    online.mockRejectedValue({ code: 'UNAVAILABLE', message: 'Pip couldn\'t go online.' });
    render(<AskPipView isOnline onShow={() => {}} />);
    await ask('dark mode');
    expect(screen.getByText(/from the guide on this PC/)).toBeTruthy();
    expect(screen.getByText(/Under Appearance in Settings/)).toBeTruthy();
  });

  it('drops an answer that comes after the chat was cleared', async () => {
    let finish!: (a: { answer: string; view: null }) => void;
    online.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    render(<AskPipView isOnline onShow={() => {}} />);
    await ask('Hello?');
    act(clearChat);
    await act(async () => finish({ answer: 'Too late', view: null }));
    expect(screen.queryByText('Too late')).toBeNull();
  });
});
