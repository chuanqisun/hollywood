export interface TrackLike {
  readonly id: string;
  readonly label?: string;
  stop(): void;
}

export interface StreamLike<TTrack extends TrackLike = TrackLike> {
  getVideoTracks(): readonly TTrack[];
  getAudioTracks(): readonly TTrack[];
}

export interface SplitDisplayTracksResult<TTrack extends TrackLike = TrackLike> {
  readonly videoTrack: TTrack;
  readonly audioTrack: TTrack | null;
  readonly screenLabel: string;
  readonly audioLabel: string | null;
}

export function splitDisplayStreamTracks<TTrack extends TrackLike>(
  displayStream: StreamLike<TTrack>,
  displaySurface: string,
): SplitDisplayTracksResult<TTrack> {
  const videoTrack = displayStream.getVideoTracks()[0];
  if (!videoTrack) throw new Error("Display capture returned no video track.");
  const audioTrack = displayStream.getAudioTracks()[0] ?? null;
  const screenLabel = videoTrack.label?.trim() || `Screen (${displaySurface})`;
  const audioLabel = audioTrack ? buildDisplayAudioLabel(audioTrack.label, screenLabel) : null;
  return { videoTrack, audioTrack, screenLabel, audioLabel };
}

function buildDisplayAudioLabel(audioTrackLabel: string | undefined, screenLabel: string): string {
  const trimmed = audioTrackLabel?.trim();
  return trimmed && trimmed !== screenLabel ? trimmed : `${screenLabel} (Audio)`;
}
