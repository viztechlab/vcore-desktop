// Port of the ONLYOFFICE DocsAPI type surface used by the office preview
// viewer (from ZIZIYI office-website utils/editor/types.ts, AGPL-3.0).
// Window-level globals (DocsAPI, Asc) are typed loosely - they are injected
// by the vendored api.js / sdkjs scripts.

export interface DocEditor {
    destroyEditor: (cmd?: string) => void;
    downloadAs: (data: unknown) => void;
    serviceCommand: (command: string, data: unknown) => void;
    refreshFile: (data: unknown) => void;
    requestClose: (data: unknown) => void;
    setReferenceData: (data: unknown) => void;
    setReferenceSource: (data: unknown) => void;
    setRequestedDocument: (data: unknown) => void;
    setRequestedSpreadsheet: (data: unknown) => void;
    setRevisedFile: (data: unknown) => void;
    setSharingSettings: (data: unknown) => void;
    showMessage: (title: string, msg: string) => void;
}

export type User = {
    id: string;
    name: string;
};

export type Participant = {
    connectionId: string;
    encrypted: boolean;
    id: string;
    idOriginal: string;
    indexUser: number;
    isCloseCoAuthoring: boolean;
    isLiveViewer: boolean;
    username: string;
    view: boolean;
};

export const enum AscSaveTypes {
    PartStart = 0,
    Part = 1,
    Complete = 2,
    CompleteAll = 3,
}

export const enum DocumentType {
    Word = 'word',
    Cell = 'cell',
    Slide = 'slide',
    Draw = 'draw',
    Pdf = 'pdf',
}

export const enum AvsFileType {
    AVS_FILE_UNKNOWN = 0x0000,
    AVS_FILE_DOCUMENT_DOCX = 0x0041,
    AVS_FILE_DOCUMENT_DOC = 0x0042,
    AVS_FILE_DOCUMENT_ODT = 0x0043,
    AVS_FILE_DOCUMENT_RTF = 0x0044,
    AVS_FILE_DOCUMENT_TXT = 0x0045,
    AVS_FILE_DOCUMENT_HTML = 0x0046,
    AVS_FILE_DOCUMENT_MHT = 0x0047,
    AVS_FILE_DOCUMENT_EPUB = 0x0048,
    AVS_FILE_DOCUMENT_FB2 = 0x0049,
    AVS_FILE_DOCUMENT_MOBI = 0x004a,
    AVS_FILE_DOCUMENT_DOCM = 0x004b,
    AVS_FILE_DOCUMENT_DOTX = 0x004c,
    AVS_FILE_DOCUMENT_DOTM = 0x004d,
    AVS_FILE_DOCUMENT_ODT_FLAT = 0x004e,
    AVS_FILE_DOCUMENT_OTT = 0x004f,
    AVS_FILE_DOCUMENT_DOC_FLAT = 0x0050,
    AVS_FILE_DOCUMENT_DOCX_FLAT = 0x0051,
    AVS_FILE_DOCUMENT_HTML_IN_CONTAINER = 0x0052,
    AVS_FILE_DOCUMENT_DOCX_PACKAGE = 0x0054,
    AVS_FILE_DOCUMENT_OFORM = 0x0055,
    AVS_FILE_DOCUMENT_DOCXF = 0x0056,
    AVS_FILE_DOCUMENT_OFORM_PDF = 0x0057,
    AVS_FILE_PRESENTATION_PPTX = 0x0081,
    AVS_FILE_PRESENTATION_PPT = 0x0082,
    AVS_FILE_PRESENTATION_ODP = 0x0083,
    AVS_FILE_PRESENTATION_PPSX = 0x0084,
    AVS_FILE_PRESENTATION_PPTM = 0x0085,
    AVS_FILE_PRESENTATION_PPSM = 0x0086,
    AVS_FILE_PRESENTATION_POTX = 0x0087,
    AVS_FILE_PRESENTATION_POTM = 0x0088,
    AVS_FILE_PRESENTATION_ODP_FLAT = 0x0089,
    AVS_FILE_PRESENTATION_OTP = 0x008a,
    AVS_FILE_PRESENTATION_PPTX_PACKAGE = 0x008b,
    AVS_FILE_PRESENTATION_ODG = 0x008c,
    AVS_FILE_SPREADSHEET_XLSX = 0x0101,
    AVS_FILE_SPREADSHEET_XLS = 0x0102,
    AVS_FILE_SPREADSHEET_ODS = 0x0103,
    AVS_FILE_SPREADSHEET_CSV = 0x0104,
    AVS_FILE_SPREADSHEET_XLSM = 0x0105,
    AVS_FILE_SPREADSHEET_XLTX = 0x0106,
    AVS_FILE_SPREADSHEET_XLTM = 0x0107,
    AVS_FILE_SPREADSHEET_XLSB = 0x0108,
    AVS_FILE_SPREADSHEET_ODS_FLAT = 0x0109,
    AVS_FILE_SPREADSHEET_OTS = 0x010a,
    AVS_FILE_SPREADSHEET_XLSX_FLAT = 0x010b,
    AVS_FILE_SPREADSHEET_XLSX_PACKAGE = 0x010c,
    AVS_FILE_CROSSPLATFORM_PDF = 0x0201,
    AVS_FILE_CROSSPLATFORM_PDFA = 0x0209,
    AVS_FILE_DRAW_VSDX = 0x4001,
}

export interface X2tConvertParams {
    data: ArrayBuffer;
    fileFrom: string;
    fileTo: string;
    formatFrom?: number;
    formatTo?: number;
    media?: { [key: string]: Uint8Array };
    fonts?: { [key: string]: Uint8Array };
    themes?: { [key: string]: Uint8Array };
}

export interface X2tConvertResult {
    output: Uint8Array<ArrayBuffer> | null;
    media: { [key: string]: Uint8Array<ArrayBuffer> };
}

export type OfficeTheme =
    | 'theme-light'
    | 'theme-classic-light'
    | 'theme-white'
    | 'theme-dark'
    | 'theme-night'
    | 'theme-contrast-dark';

export interface ServerOptions {
    onSave?: (data: { buffer: Uint8Array; title: string }) => void;
}

export interface SaveResult {
    buffer: Uint8Array;
    title: string;
    fileType: string;
}
