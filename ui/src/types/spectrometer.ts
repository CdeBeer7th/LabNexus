// src/types/spectrometer.ts
// Shared TS mirror of labnexus_server/web/api/spectrometers/structured_schema.py
// (UnifiedPlateReaderOutput, v2 columnar format). Single source of truth for
// SpectrometerSummary.tsx and the spectrometer-to-EnzymeML linking flow.

export interface Quantity {
    value: number;
    unit: string;
}

export interface DeviceControl {
    measurement_type: string;
    detector_wavelength: Quantity | null;
    excitation_wavelength: Quantity | null;
    emission_wavelength: Quantity | null;
    compartment_temperature: Quantity | null;
    pathlength: Quantity | null;
    pathlength_corrected: boolean | null;
    number_of_averages: number | null;
    detector_gain: string | null;
    scan_position: string | null;
    detector_bandwidth: Quantity | null;
    excitation_bandwidth: Quantity | null;
    integration_time: Quantity | null;
    detector_distance: Quantity | null;
}

export interface SeriesData {
    location: string;
    values: (number | null)[] | null;
    value: number | null;
    sample_identifier: string | null;
    sample_role: string | null;
    group_identifier: string | null;
}

export interface AuxiliarySeries {
    name: string;
    unit: string;
    values: (number | null)[];
}

export interface Domain {
    name: string;
    unit: string;
    values: number[];
}

export interface MeasurementGroup {
    device_control: DeviceControl;
    measure_unit: string;
    domain: Domain | null;
    series: SeriesData[];
    auxiliary: AuxiliarySeries[];
    plate_well_count: number | null;
    measurement_time: string | null;
    analytical_method_identifier: string | null;
}

export interface InstrumentMetadata {
    file: {
        file_name: string | null;
        raw_file_format: string | null;
        file_identifier: string | null;
        original_file_path: string | null;
        encoding: string | null;
        checksum: string | null;
    };
    software: {
        software_name: string | null;
        software_version: string | null;
        asm_converter_name: string | null;
        asm_converter_version: string | null;
    };
    device: {
        manufacturer: string;
        model_number: string | null;
        device_identifier: string | null;
        equipment_serial_number: string | null;
        firmware_version: string | null;
        device_type: string;
        supported_measurement_types: string[];
    };
    experiment: {
        experiment_identifier: string | null;
        experiment_type: string | null;
        protocol_name: string | null;
        analyst: string | null;
        measurement_time: string | null;
        container_type: string | null;
        well_count: number | null;
        plate_layout_columns: number | null;
        plate_layout_rows: number | null;
    };
    custom_info: Record<string, unknown>;
}

export interface UnifiedPlateReaderOutput {
    schema_version: string;
    metadata: InstrumentMetadata;
    measurement_groups: MeasurementGroup[];
}

export interface SpectrometerUploadResult {
    file_id: string;
    data: UnifiedPlateReaderOutput;
}
