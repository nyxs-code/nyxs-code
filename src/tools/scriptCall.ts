/** What a script of the model (lib/codemode) adds to the options of the tools it calls. A tool may
 *  answer it better than text for reading: a file as it is, a list as a list. */
export interface ScriptCallOptions {
  fromScript?: boolean;
}

export const isScriptCall = (options: unknown): boolean => (options as ScriptCallOptions | undefined)?.fromScript === true;
