//! 曲ファイルを、IIDX が使っているのと同じ DirectSound DMO（dsdmo.dll）に通して WAV に保存する。
//! パラメータは E:\beetmania\iidx_fx_params.json の実測値。
//!
//! 使い方: cargo run --release -- <曲ファイル> [出力フォルダ] [開始秒] [長さ秒]

use std::{error::Error, fs, io::Write, mem::ManuallyDrop, path::Path};
use symphonia::core::{audio::SampleBuffer, errors::Error as SymError, io::MediaSourceStream, probe::Hint};
use windows::core::{Interface, GUID};
use windows::Win32::Media::Audio::{DirectSound::*, WAVEFORMATEX};
use windows::Win32::Media::DxMediaObjects::{IMediaObject, IMediaObjectInPlace, DMO_MEDIA_TYPE};
use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED};

type Res<T> = Result<T, Box<dyn Error>>;

const MEDIATYPE_AUDIO: GUID = GUID::from_u128(0x73647561_0000_0010_8000_00aa00389b71);
const SUBTYPE_IEEE_FLOAT: GUID = GUID::from_u128(0x00000003_0000_0010_8000_00aa00389b71);
const FORMAT_WAVEFORMATEX: GUID = GUID::from_u128(0x05589f81_c356_11ce_bf01_00aa0055595a);

const EQ_CENTERS: [f32; 9] = [80.0, 113.0, 225.0, 450.0, 900.0, 1800.0, 3600.0, 7300.0, 15000.0];
const EQ_SEMITONES: [f32; 9] = [17.0, 12.0, 6.0, 7.5, 8.0, 12.0, 6.0, 5.0, 5.0];
/// 実機で記録した9バンドの値の一例（どのスライダー位置かは未確認）
const EQ_OBSERVED: [f32; 9] = [9.0, 1.5, 1.5, 4.286, 3.571, 1.286, 1.5, 5.0, 7.5];

#[derive(Clone, Copy)]
enum Fx {
    Off,
    Compressor(f32),
    Echo(f32),
    Chorus(f32),
    Gargle(u32, u32),
    Eq([f32; 9]),
}

/// DMO を1つ作り、32bit float の形式を設定してから、パラメータを入れる。
unsafe fn dmo<P: Interface>(class: &GUID, rate: u32, channels: u16, set: impl FnOnce(&P) -> windows::core::Result<()>) -> Res<IMediaObjectInPlace> {
    let object: IMediaObject = CoCreateInstance(class, None, CLSCTX_INPROC_SERVER)?;
    let align = channels * 4;
    let mut wave = WAVEFORMATEX {
        wFormatTag: 3, // WAVE_FORMAT_IEEE_FLOAT
        nChannels: channels,
        nSamplesPerSec: rate,
        nAvgBytesPerSec: rate * align as u32,
        nBlockAlign: align,
        wBitsPerSample: 32,
        cbSize: 0,
    };
    let media = DMO_MEDIA_TYPE {
        majortype: MEDIATYPE_AUDIO,
        subtype: SUBTYPE_IEEE_FLOAT,
        bFixedSizeSamples: true.into(),
        bTemporalCompression: false.into(),
        lSampleSize: align as u32,
        formattype: FORMAT_WAVEFORMATEX,
        pUnk: ManuallyDrop::new(None),
        cbFormat: size_of::<WAVEFORMATEX>() as u32,
        pbFormat: (&mut wave as *mut WAVEFORMATEX).cast(),
    };
    object.SetInputType(0, Some(&media), 0)?;
    object.SetOutputType(0, Some(&media), 0)?;
    set(&object.cast::<P>()?)?;
    Ok(object.cast()?)
}

unsafe fn chain(fx: Fx, rate: u32, channels: u16) -> Res<Vec<IMediaObjectInPlace>> {
    Ok(match fx {
        Fx::Off => vec![],
        Fx::Compressor(ratio) => vec![dmo::<IDirectSoundFXCompressor>(&GUID_DSFX_STANDARD_COMPRESSOR, rate, channels, |f| {
            f.SetAllParameters(&DSFXCompressor { fGain: 1.0, fAttack: 10.0, fRelease: 200.0, fThreshold: -20.0, fRatio: ratio, fPredelay: 4.0 })
        })?],
        Fx::Echo(wet) => vec![dmo::<IDirectSoundFXEcho>(&GUID_DSFX_STANDARD_ECHO, rate, channels, |f| {
            f.SetAllParameters(&DSFXEcho { fWetDryMix: wet, fFeedback: 50.0, fLeftDelay: 300.0, fRightDelay: 300.0, lPanDelay: 0 })
        })?],
        Fx::Chorus(wet) => vec![dmo::<IDirectSoundFXChorus>(&GUID_DSFX_STANDARD_CHORUS, rate, channels, |f| {
            f.SetAllParameters(&DSFXChorus { fWetDryMix: wet, fDepth: 40.0, fFeedback: 40.0, fFrequency: 1.1, lWaveform: 1, fDelay: 16.0, lPhase: 3 })
        })?],
        Fx::Gargle(hz, shape) => vec![dmo::<IDirectSoundFXGargle>(&GUID_DSFX_STANDARD_GARGLE, rate, channels, |f| {
            f.SetAllParameters(&DSFXGargle { dwRateHz: hz, dwWaveShape: shape })
        })?],
        Fx::Eq(gains) => {
            let mut bands = vec![];
            for i in 0..9 {
                // ParamEq の中心周波数は、サンプリング周波数の 1/3 まで
                let center = EQ_CENTERS[i].min(rate as f32 / 3.0);
                bands.push(dmo::<IDirectSoundFXParamEq>(&GUID_DSFX_STANDARD_PARAMEQ, rate, channels, |f| {
                    f.SetAllParameters(&DSFXParamEq { fCenter: center, fBandwidth: EQ_SEMITONES[i], fGain: gains[i] })
                })?);
            }
            bands
        }
    })
}

/// DMO は float の形式でも、±32768 を最大音量として扱う（16bit と同じ物差し）。
/// ±1.0 のまま渡すと、コンプが全部を「小さい音」とみなして圧縮しない。
const FULL_SCALE: f32 = 32768.0;

/// 10ms ずつ順番に通す。入出力は ±1.0 が最大。
unsafe fn render(fx: Fx, input: &[f32], rate: u32, channels: u16) -> Res<Vec<f32>> {
    let objects = chain(fx, rate, channels)?;
    let mut output: Vec<f32> = input.iter().map(|s| s * FULL_SCALE).collect();
    for block in output.chunks_mut((rate / 100) as usize * channels as usize) {
        let bytes = std::slice::from_raw_parts_mut(block.as_mut_ptr().cast::<u8>(), size_of_val(block));
        for object in &objects {
            object.Process(bytes, 0, 0)?;
        }
    }
    output.iter_mut().for_each(|s| *s /= FULL_SCALE);
    Ok(output)
}

/// 曲ファイルを float の波形にする。戻り値は（交互に並んだサンプル, 周波数, チャンネル数）。
fn decode(path: &Path) -> Res<(Vec<f32>, u32, u16)> {
    let stream = MediaSourceStream::new(Box::new(fs::File::open(path)?), Default::default());
    let mut hint = Hint::new();
    if let Some(ext) = path.extension().and_then(|e| e.to_str()) {
        hint.with_extension(ext);
    }
    let mut format = symphonia::default::get_probe().format(&hint, stream, &Default::default(), &Default::default())?.format;
    let track = format.default_track().ok_or("音声が入っていません")?;
    let id = track.id;
    let mut decoder = symphonia::default::get_codecs().make(&track.codec_params, &Default::default())?;
    let (mut samples, mut rate, mut channels) = (vec![], 0, 0);
    loop {
        let packet = match format.next_packet() {
            Ok(p) => p,
            Err(SymError::IoError(e)) if e.kind() == std::io::ErrorKind::UnexpectedEof => break,
            Err(e) => return Err(e.into()),
        };
        if packet.track_id() != id {
            continue;
        }
        let decoded = match decoder.decode(&packet) {
            Ok(d) => d,
            Err(SymError::DecodeError(_)) => continue, // 壊れた部分は飛ばす
            Err(e) => return Err(e.into()),
        };
        let spec = *decoded.spec();
        (rate, channels) = (spec.rate, spec.channels.count() as u16);
        let mut buffer = SampleBuffer::<f32>::new(decoded.capacity() as u64, spec);
        buffer.copy_interleaved_ref(decoded);
        samples.extend_from_slice(buffer.samples());
    }
    if !(1..=2).contains(&channels) {
        return Err("モノラルかステレオの曲だけ扱えます".into());
    }
    Ok((samples, rate, channels))
}

/// 16bit の WAV で保存する。
fn write_wav(path: &Path, samples: &[f32], gain: f32, rate: u32, channels: u16) -> Res<()> {
    let size = samples.len() as u32 * 2;
    let align = channels * 2;
    let mut out = Vec::with_capacity(44 + size as usize);
    out.extend_from_slice(b"RIFF");
    out.extend((36 + size).to_le_bytes());
    out.extend_from_slice(b"WAVEfmt ");
    out.extend(16u32.to_le_bytes());
    out.extend(1u16.to_le_bytes());
    out.extend(channels.to_le_bytes());
    out.extend(rate.to_le_bytes());
    out.extend((rate * align as u32).to_le_bytes());
    out.extend(align.to_le_bytes());
    out.extend(16u16.to_le_bytes());
    out.extend_from_slice(b"data");
    out.extend(size.to_le_bytes());
    for s in samples {
        out.extend((((s * gain).clamp(-1.0, 1.0) * 32767.0).round() as i16).to_le_bytes());
    }
    fs::File::create(path)?.write_all(&out)?;
    Ok(())
}

fn peak(samples: &[f32]) -> f32 {
    samples.iter().fold(0.0, |m, s| m.max(s.abs()))
}

fn main() -> Res<()> {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let Some(input) = args.first() else {
        return Err("使い方: dmo-render <曲ファイル> [出力フォルダ] [開始秒] [長さ秒]".into());
    };
    let folder = Path::new(args.get(1).map_or("out", String::as_str));
    let start: f64 = args.get(2).map_or(Ok(30.0), |s| s.parse())?;
    let length: f64 = args.get(3).map_or(Ok(30.0), |s| s.parse())?;

    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok()? };
    let (all, rate, channels) = decode(Path::new(input))?;
    let frame = |sec: f64| ((sec * rate as f64) as usize * channels as usize).min(all.len());
    // 曲が短くて開始位置に届かないときは、頭から使う
    let from = if frame(start) < all.len() { frame(start) } else { 0 };
    let cut = &all[from..(from + frame(length)).min(all.len())];
    println!("{rate}Hz {channels}ch / {:.1}秒を処理します", cut.len() as f64 / channels as f64 / rate as f64);

    let variants = [
        ("00_off", Fx::Off),
        ("11_compressor_1", Fx::Compressor(5.0)),
        ("12_compressor_2", Fx::Compressor(7.5)),
        ("13_compressor_3", Fx::Compressor(10.0)),
        ("21_echo_1", Fx::Echo(5.0)),
        ("22_echo_2", Fx::Echo(15.0)),
        ("23_echo_3", Fx::Echo(25.0)),
        ("31_chorus_1", Fx::Chorus(20.0)),
        ("32_chorus_2", Fx::Chorus(40.0)),
        ("33_chorus_3", Fx::Chorus(60.0)),
        ("41_gargle_1", Fx::Gargle(8, 0)),
        ("42_gargle_2", Fx::Gargle(12, 1)),
        ("43_gargle_3", Fx::Gargle(16, 1)),
        ("51_eq_sample", Fx::Eq(EQ_OBSERVED)),
    ];
    let mut results = vec![];
    for (name, fx) in variants {
        results.push((name, unsafe { render(fx, cut, rate, channels) }?));
    }

    // 聴き比べで音量の差が分かるように、全ファイルに同じ倍率をかける
    let loudest = results.iter().fold(0.0f32, |m, (_, s)| m.max(peak(s)));
    let gain = (0.99 / loudest).min(1.0);
    fs::create_dir_all(folder)?;
    for (name, samples) in &results {
        write_wav(&folder.join(format!("{name}.wav")), samples, gain, rate, channels)?;
        println!("{name:<18} ピーク {:+.1} dB", 20.0 * peak(samples).log10());
    }
    println!("全ファイル共通で {:+.1} dB してから保存しました: {}", 20.0 * gain.log10(), folder.display());
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    /// 大きい音だけが圧縮され、小さい音は fGain の +1dB だけになる。
    #[test]
    fn compressor_compresses_only_loud_sound() {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok().unwrap() };
        let change = |level: f32| {
            let amp = 10f32.powf(level / 20.0);
            let sine: Vec<f32> = (0..88200).map(|i| amp * (std::f32::consts::TAU * 1000.0 * (i / 2) as f32 / 44100.0).sin()).collect();
            let out = unsafe { render(Fx::Compressor(7.5), &sine, 44100, 2) }.unwrap();
            20.0 * peak(&out[out.len() / 2..]).log10() - level
        };
        assert!((change(-30.0) - 1.0).abs() < 0.1, "{}", change(-30.0));
        assert!(change(-3.0) < -5.0, "{}", change(-3.0));
    }
}
