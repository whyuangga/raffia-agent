export declare const DOWNLOAD_SUBDIR = "downloads";
export declare const MAX_UPLOAD_FILES = 10;
/** A safe single file name: no folders, no characters Windows refuses, not empty. */
export declare function safeFileName(raw: string, fallback?: string): string;
/** `name.ext`, or `name (1).ext`, `name (2).ext`, … when taken (on disk or in `taken`). */
export declare function uniquePath(dir: string, name: string, taken?: Set<string>, exists?: (p: string) => boolean): string;
/**
 * A download folder chosen in the settings: `~` / `~/…` is the home folder; anything that is not an absolute path
 * (after that) is ignored, so a typo never lands files in some relative place.
 */
export declare function folderSetting(raw: unknown, home: string): string;
export declare function ensureDir(dir: string): Promise<string>;
/** Extension for a MIME type when the URL / headers give no file name. */
export declare function extForMime(mime: string): string;
/** File name from a Content-Disposition header, if any. */
export declare function nameFromDisposition(header: string | undefined): string;
/** Last path segment of a URL ("" for blob:, data: and bare hosts). */
export declare function nameFromUrl(url: string): string;
/**
 * Check the files the agent wants to upload and return their absolute paths. Throws with a short reason
 * (in Indonesian, for the model) when a path leaves the allowed folders, is a symlink, or is not a file.
 */
export declare function resolveUploads(files: unknown, roots: string[]): Promise<string[]>;
/** "downloads/foto.png" when inside the workspace, else the absolute path. */
export declare function displayPath(file: string, workspace?: string): string;
