import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Button } from '@jasonkeung/design-system/button';
import { Input } from '@jasonkeung/design-system/input';
import { Mic, MicOff, PhoneOff } from 'lucide-react';
import type { VoiceSession } from '../../shared/domain.js';
import { errorMessage, type Client } from '../api.js';

type CallState = { session: VoiceSession; agentName: string; phase: 'Connecting' | 'Listening' | 'Speaking';
  captions: string[]; muted: boolean; tool?: string; taskRunning?: boolean; ending?: boolean };
type Media = {
  context: AudioContext;
  stream?: MediaStream;
  socket?: WebSocket;
  capture?: AudioWorkletNode;
  session?: VoiceSession;
  playback: Set<AudioBufferSourceNode>;
  playAt: number;
  muted: boolean;
  ending?: boolean;
};

function cutPlayback(media: Media) {
  for (const source of media.playback) source.stop();
  media.playback.clear();
  media.playAt = 0;
}

function stopMedia(media: Media) {
  cutPlayback(media);
  media.capture?.disconnect();
  for (const track of media.stream?.getTracks() ?? []) track.stop();
  media.socket?.close();
  if (media.context.state !== 'closed') void media.context.close().catch(() => undefined);
}

function play(media: Media, data: string, finished: () => void) {
  const bytes = Uint8Array.from(atob(data), character => character.charCodeAt(0));
  const samples = Math.floor(bytes.length / 2);
  if (!samples) return;
  const pcm = new DataView(bytes.buffer);
  const audio = media.context.createBuffer(1, samples, 24000);
  const channel = audio.getChannelData(0);
  for (let index = 0; index < samples; index++) channel[index] = pcm.getInt16(index * 2, true) / 32768;
  const source = media.context.createBufferSource();
  const start = Math.max(media.playAt, media.context.currentTime);
  media.playAt = start + audio.duration;
  source.buffer = audio;
  source.connect(media.context.destination);
  media.playback.add(source);
  source.onended = () => {
    source.disconnect();
    if (media.playback.delete(source) && !media.playback.size) finished();
  };
  source.start(start);
}

const toolLabels: Record<string, string> = {
  run_task: 'Working on task', post_thread_reply: 'Post to thread', add_whiteboard_note: 'Update whiteboard',
};

export function useVoiceCall(client: Client, channelId: string, onChange: () => void) {
  const [call, setCall] = useState<CallState>();
  const media = useRef<Media>(null);
  const [starting, setStarting] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => () => {
    const current = media.current;
    media.current = null;
    if (current) {
      stopMedia(current);
      if (current.session) void client.request(`/voice/sessions/${current.session.call.id}/end`, 'POST').catch(() => undefined);
    }
  }, [client]);

  async function start(agentId: string, agentName: string, threadId?: string) {
    if (media.current) return;
    if (!navigator.mediaDevices?.getUserMedia || typeof AudioContext === 'undefined') {
      throw new Error('Voice calls need microphone access in a secure browser.');
    }
    const current: Media = { context: new AudioContext(), playback: new Set(), playAt: 0, muted: false };
    media.current = current;
    setStarting(true);
    setError('');
    try {
      const firstSteps = Promise.all([current.context.resume(), current.context.audioWorklet.addModule('/voice-capture.js')]);
      const microphone = navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } })
        .then(stream => {
          if (media.current === current) current.stream = stream;
          else for (const track of stream.getTracks()) track.stop();
          return stream;
        });
      const [, stream] = await Promise.all([firstSteps, microphone]);
      if (media.current !== current) return;
      const session = await client.request<VoiceSession>('/voice/sessions', 'POST', { channelId, agentId, threadId });
      current.session = session;
      if (media.current !== current) {
        await client.request(`/voice/sessions/${session.call.id}/end`, 'POST');
        return;
      }
      const url = new URL(session.wsPath, window.location.href);
      url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const socket = new WebSocket(url);
      current.socket = socket;
      const capture = new AudioWorkletNode(current.context, 'voice-capture');
      current.capture = capture;
      const source = current.context.createMediaStreamSource(stream);
      let ready = false;
      let captionLines: { text: string; speaker: string; at: string }[] = [];
      capture.port.onmessage = ({ data }: MessageEvent<unknown>) => {
        if (ready && !current.muted && data instanceof ArrayBuffer && socket.readyState === WebSocket.OPEN && socket.bufferedAmount < 65536) {
          socket.send(JSON.stringify({ type: 'audio', data: btoa(String.fromCharCode(...new Uint8Array(data))) }));
        }
      };
      source.connect(capture);
      capture.connect(current.context.destination);
      setCall({ session, agentName, phase: 'Connecting', captions: [], muted: false });
      socket.onmessage = ({ data }) => {
        if (media.current !== current || typeof data !== 'string') return;
        let frame: unknown;
        try { frame = JSON.parse(data); } catch { return; }
        if (!frame || typeof frame !== 'object' || !('type' in frame)) return;
        if (frame.type === 'ready') {
          ready = true;
          setCall(previous => previous && { ...previous, phase: 'Listening' });
        } else if (frame.type === 'audio' && 'data' in frame && typeof frame.data === 'string') {
          try {
            play(current, frame.data, () => setCall(previous => previous && { ...previous, phase: 'Listening' }));
            setCall(previous => previous && { ...previous, phase: 'Speaking' });
          } catch { setError('An audio packet could not be played.'); }
        } else if (frame.type === 'interrupted') {
          cutPlayback(current);
          setCall(previous => previous && { ...previous, phase: 'Listening' });
        } else if (frame.type === 'transcript' && 'line' in frame) {
          const line = frame.line;
          if (!line || typeof line !== 'object' || !('speaker' in line) || !('at' in line) || !('text' in line) ||
              typeof line.text !== 'string' || typeof line.at !== 'string' || typeof line.speaker !== 'string') return;
          const previous = captionLines.at(-1);
          if (previous?.at === line.at && previous.speaker === line.speaker) captionLines.pop();
          captionLines = [...captionLines.slice(-3), { speaker: line.speaker, at: line.at, text: line.text }];
          setCall(previousCall => previousCall && { ...previousCall, captions: captionLines.map(item =>
            `${item.speaker === 'agent' ? agentName : 'You'}: ${item.text}`) });
        } else if (frame.type === 'tool' && 'name' in frame && typeof frame.name === 'string' &&
            'status' in frame && typeof frame.status === 'string') {
          const label = toolLabels[frame.name] ?? 'Tool';
          const status = frame.status;
          const detail = 'detail' in frame && typeof frame.detail === 'string' ? ` (${frame.detail})` : '';
          if (frame.name === 'run_task') {
            const taskRunning = status === 'running' || ('pending' in frame && frame.pending === true);
            setCall(previous => previous && { ...previous, taskRunning,
              tool: taskRunning ? label : `${status === 'completed' ? 'Task completed' : 'Task failed'}${detail}` });
          } else {
            setCall(previous => previous && !previous.taskRunning
              ? { ...previous, tool: `${label} · ${status}${detail}` } : previous);
          }
        } else if (frame.type === 'ended' && 'status' in frame && frame.status === 'failed') {
          setError('Voice connection ended unexpectedly.');
        }
      };
      socket.onerror = () => setError('Voice connection could not be established.');
      socket.onclose = () => {
        if (media.current !== current) return;
        media.current = null;
        stopMedia(current);
        setCall(undefined);
        if (!ready && !current.ending) setError('Voice connection could not be established.');
        onChange();
      };
      return session;
    } catch (failure) {
      if (media.current === current) media.current = null;
      stopMedia(current);
      if (current.session) void client.request(`/voice/sessions/${current.session.call.id}/end`, 'POST').catch(() => undefined);
      throw failure;
    } finally {
      setStarting(false);
    }
  }

  function send(frame: { type: 'text'; text: string } | { type: 'mute' }) {
    const socket = media.current?.socket;
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(frame));
  }

  function toggleMute() {
    const current = media.current;
    if (!current) return;
    current.muted = !current.muted;
    for (const track of current.stream?.getAudioTracks() ?? []) track.enabled = !current.muted;
    if (current.muted) send({ type: 'mute' });
    setCall(previous => previous && { ...previous, muted: current.muted });
  }

  async function end() {
    const current = media.current;
    if (!current?.session) return;
    setCall(previous => previous && { ...previous, ending: true });
    current.muted = true;
    current.ending = true;
    for (const track of current.stream?.getAudioTracks() ?? []) track.stop();
    cutPlayback(current);
    try {
      await client.request(`/voice/sessions/${current.session.call.id}/end`, 'POST');
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      if (media.current === current) {
        media.current = null;
        stopMedia(current);
      }
      setCall(undefined);
      onChange();
    }
  }

  return { call, error, starting, start, end, toggleMute, nudge: (text: string) => send({ type: 'text', text }) };
}

export function VoiceCallBar({ call, onMute, onNudge, onEnd }: {
  call: CallState; onMute: () => void; onNudge: (text: string) => void; onEnd: () => void;
}) {
  const [text, setText] = useState('');
  const pending = call.phase === 'Connecting' || call.ending;
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!text.trim() || pending) return;
    onNudge(text.trim());
    setText('');
  }

  return <section className="voice-call-bar" aria-label="Live voice call">
    <div className="voice-call-heading">
      <div><strong>Call with {call.agentName}</strong><p role="status">{call.ending ? 'Ending…' : call.phase}</p></div>
      <div className="board-controls">
        <Button size="sm" variant="outline" aria-pressed={call.muted} onClick={onMute} disabled={call.ending}>
          {call.muted ? <MicOff aria-hidden="true" /> : <Mic aria-hidden="true" />}{call.muted ? 'Unmute mic' : 'Mute mic'}
        </Button>
        <Button size="sm" variant="destructive" onClick={onEnd} disabled={call.ending}><PhoneOff aria-hidden="true" />End call</Button>
      </div>
    </div>
    {call.captions.length > 0 && <div className="voice-captions" aria-label="Live captions" aria-live="polite">
      {call.captions.map((line, index) => <p key={index}>{line}</p>)}
    </div>}
    {call.tool && <p role="status">{call.tool}</p>}
    <form className="surface-form-row" onSubmit={submit}>
      <Input name="nudge" aria-label="Text nudge" placeholder="Send a text nudge" disabled={pending} value={text} maxLength={4000}
        onChange={event => setText(event.currentTarget.value)} />
      <Button size="sm" variant="outline" type="submit" disabled={pending || !text.trim()}>Send</Button>
    </form>
  </section>;
}
