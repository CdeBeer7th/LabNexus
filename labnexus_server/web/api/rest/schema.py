# BEGIN: 4d5f8a6b5c7a
from enum import Enum
from typing import Any
from uuid import UUID

from pydantic import BaseModel, ConfigDict

# ── Response models (OpenAPI-serialisable) ──────────────────────────────────


class StatusResponse(BaseModel):
    detail: str


class StoredFileResponse(StatusResponse):
    new_id: str


class NewFileResponse(BaseModel):
    status: str
    new_id: str


class ConvertedFileResponse(BaseModel):
    status: str
    new_id: str
    file_name: str
    jsonld: str


class ViewerCountResponse(BaseModel):
    viewer_count: int


class WorkspaceFileInfo(BaseModel):
    id: str
    file_name: str
    type: str | None = None
    last_modified: str | None = None
    size: int | None = None
    is_structured: bool = False
    is_enzymeml: bool = False


class WorkspaceListItem(BaseModel):
    id: str
    name: str
    files: list[WorkspaceFileInfo]
    owned: bool
    view_emails: list[str] | None = None
    edit_emails: list[str] | None = None
    pending_invitations: list[Any] | None = None
    edit_access: bool | None = None
    view_access: bool | None = None


class FileMetaEntry(BaseModel):
    file_name: str
    uploaded_date: str


class FilesDictResponse(BaseModel):
    all_attached_files: dict[str, FileMetaEntry]
    omex_attached_files: dict[str, FileMetaEntry]
    data_attached_files: dict[str, FileMetaEntry]


class WorkspaceIdResponse(BaseModel):
    id: str


class PlateDataResponse(BaseModel):
    data: dict[str, Any]
    spec: str


class RawJsonDataResponse(BaseModel):
    headers: list[str]
    data: str
    file_name: str


class AnnotationStateResponse(BaseModel):
    headers: list[str]
    measurements: dict[str, Any]


# ────────────────────────────────────────────────────────────────────────────


class OmexEntry(BaseModel):
    location: str
    format: str
    master: bool


class ManifestResponse(BaseModel):
    filename: str
    entries: list[OmexEntry]


class WorkspaceShareDTO(BaseModel):
    recipient_email: str
    workspace_id: UUID
    view_acccess: bool
    edit_access: bool


class WorkspaceRevokeDTO(BaseModel):
    recipient_email: str
    workspace_id: UUID
    revoke_view_acccess: bool
    revoke_edit_access: bool


class LabwareDTO(BaseModel):
    name: str
    api_name: str
    source_url: str
    accessed: str
    well_count: int
    category: str
    max_volume: str
    well_shape: str
    length: float
    width: float
    height: float
    depth: float
    diameter: float
    x_offset: float
    y_offset: float
    x_spacing: float
    y_spacing: float
    manufacturer_catalog_number: str
    model_config = ConfigDict(from_attributes=True)


class FileStoreModelDTO(BaseModel):
    id: UUID
    file_name: str
    file_type: str
    file_size: int
    user_id: UUID
    time_series_id: int
    calculated_time_series_id: int
    binary_raw_data: bytes
    enzymemarkup_json: bytes
    file_content: bytes
    model_config = ConfigDict(from_attributes=True)


# class WorkSpaceDTO(BaseModel):


class WorkSpaceBlankDTO(BaseModel):
    name: str

    class Config:
        from_attributes = True


class WorkSpaceSchemaDTO(BaseModel):
    name: str | None
    time_series: list[int] | None
    files: list[int] | None

    class Config:
        from_attributes = True


class WorkSpaceDeleteDTO(BaseModel):
    id: UUID


class WorkSpaceDTO(BaseModel):
    id: UUID
    user_id: UUID
    time_series: list[int] | None
    files: list[int] | None

    class Config:
        from_attributes = True


class FileDeleteDTO(BaseModel):
    id: UUID


class WorkSpaceShare(BaseModel):
    workspace_id: UUID
    recipient_email: str
    edit_permission: bool


# from typing import Enum
class User(BaseModel):
    username: str
    password: str
    name: str | None = None
    surname: str | None = None
    orcid: str | None = None
    affiliations: str | None = None
    institution: str | None = None


class Unit(str, Enum):
    kg = "kilogram"
    g = "gram"
    mg = "milligram"


class SpectrometerModel(str, Enum):
    multisky = "Multiskan SkyHigh"
    nano = "SpectroStar Nano"
    tec = "Tecan Spark"
    magellan = "Tecan Magellan"
    spectraMax190 = "SpectraMax 190"
    biotekEpoch2 = "Biotek Epoch 2"
    multiskanSpectrum1500 = "Multiskan Spectrum 1500"


class Author(BaseModel):
    given_name: str | None = None
    family_name: str | None = None
    mail: str | None = None
    collaborators: list[str] | None = None
    institute: str | None = None
    journal: str | None = None
    anonymity: bool = True


class Protein(BaseModel):
    pterm: str
    psource: str
    type: str | None
    concentrationFluctuation: str
    t0Concentration: str
    roles: list[str]
    source: str
    purity: str
    purityMethod: str
    storage: str


class Compound(BaseModel):
    cterm: str
    csource: str
    type: str | None
    concentrationFluctuation: str | None
    t0Concentration: str
    roles: list[str]
    source: str | None
    purity: str
    purityMethod: str
    storage: str


class Vessel(BaseModel):
    nickname: str | None
    vol: str
    vunit: str
    cap: str | None
    cunit: str
    manufacturer: str | None
    model: str | None
    defined: bool


class Measurement(BaseModel):
    proteins: dict[str, Protein]
    compounds: dict[str, Compound]
    vessels: dict[str, Vessel]


class FileState(BaseModel):
    measurements: dict[str, Measurement]
    vessels: dict[str, Vessel]


class FileGetter(BaseModel):
    file_id: UUID


class FileExporter(BaseModel):
    file_id: str
    file_format: str


class ConcentrationConvertion(BaseModel):
    file_id: int
    wavelength: float
    length: float
    coefficient: float


class FileImportTypeEnum(str, Enum):
    omex_v1 = "Pyenzyme V1 Omex"
    omex_v2 = "Pyenzyme V2 Omex"
    json_v1 = "Pyenzyme V1 JSON"
    json_v2 = "Pyenzyme V2 JSON"
    ldjson = "Pyenzyme V2 LDJSON"
    xml_v1 = "Pyenzyme V1 XML"
    xml_v2 = "Pyenzyme V2 XML"
    yaml_v1 = "Pyenzyme V1 YAML"
    yaml_v2 = "Pyenzyme V2 YAML"


# todo
class RecognisedMasterManifestIdentifiers(str, Enum):
    sbml = "http://identifiers.org/combine.specifications/omex-manifest"


# todo
class RecognisedFileIdentifiers(str, Enum):
    sbml = "http://identifiers.org/combine.specifications/sbml"
    rdf = "http://identifiers.org/combine.specifications/rdf"
    xml = "http://identifiers.org/combine.specifications/xml"
    yaml = "http://identifiers.org/combine.specifications/yaml"


# class FileImportTypeDTO(BaseModel):
#     omex_p1 = "Pyenzyme V1 Omex"
#     omex_p2 = "Pyenzyme V2 Omex"
#     json_v1 = "Pyenzyme V1 JSON"
#     json_v2 = "Pyenzyme V2 JSON"
#     ldjson = "Pyenzyme V2 LDJSON"
#     xml_p1 = "Pyenzyme V1 XML"
#     xml_p2 = "Pyenzyme V2 XML"
#     yaml_v1 = "Pyenzyme V1 YAML"
#     yaml_v2 = "Pyenzyme V2 YAML"


class PyenzymeTab(str, Enum):
    import_tab = "pyenzyme_0.jinja"
    create_tab = "pyenzyme_1.jinja"
    vis_tab = "pyenzyme_2.jinja"
    fourth_tab = "pyenzyme_3.jinja"


# class ModelName(str, Enum):
#     alexnet = "alexnet"
#     resnet = "resnet"
#     lenet = "lenet"


# class Vessel(BaseModel):
#     id: str
#     name: str
#     concentration: float
#     mass: float
#     vol: float
#     unit: Unit


class Sheet(BaseModel):
    io: str | None = None
    requested_headers: str | None = None
    file_format: str | None = None
    headerlist: list[str] | None = None
    identified_headers: list[str] | None = None
    raw_headers: list[str] | None = None
    headers_not: list[str] | None = None
    pd_recall: list[float] | None = None


class ChangeSheet(Sheet):
    sheet: Sheet
    pivot_before: bool = False
    change_header_row: int = None
    select_specific_headers_coord: list[str] | None = None

    discard_headers: list[str] | list[int] = None

    pivot_after: bool = False


class FileEdit(BaseModel):
    file_id: int
    new_name: str | None = None

    selected_columns: dict

    mol_attenuation_c: float | None = None
    path_length: float | None = None


# class PubSearchCompoundResult(BaseModel):
#     search_term : str|int
#     molecular_weight : float
#     isometric_smiles : str
#     molecular_formula : str
#     synonyms : list[str]
#     iupac_name : str
#     raw_result : list | None = None
#     cid_result : list[int] | None = None
#     user_cid : int| None = None
#     raw_json : JSON|None = None


# class SpiderResults(BaseModel, Request):
#     search_term : str|int
#     names : list
#     ids : list
#     dics : list
#     success : str
