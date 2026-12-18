declare module "jsonld" {
    const jsonld: {
        expand(input: unknown, options?: unknown): Promise<unknown>;
        compact(input: unknown, context: unknown, options?: unknown): Promise<unknown>;
    };
    export default jsonld;
}
