import type { Principal } from "@icp-sdk/core/principal";
export interface Some<T> {
    __kind__: "Some";
    value: T;
}
export interface None {
    __kind__: "None";
}
export type Option<T> = Some<T> | None;
export interface TransformationInput {
    context: Uint8Array;
    response: http_request_result;
}
export interface TransformationOutput {
    status: bigint;
    body: Uint8Array;
    headers: Array<http_header>;
}
export interface http_header {
    value: string;
    name: string;
}
export interface http_request_result {
    status: bigint;
    body: Uint8Array;
    headers: Array<http_header>;
}
export interface backendInterface {
    get24hrTicker(): Promise<string>;
    getExchangeInfo(): Promise<string>;
    getHealthStatus(): Promise<string>;
    getKlines(symbol: string, interval: string, limit: bigint): Promise<string>;
    transform(input: TransformationInput): Promise<TransformationOutput>;
}
