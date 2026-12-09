export interface ApiErrorPayload {
  ok?: false;
  code: string;
  message?: string;
  requestId?: string;
}
