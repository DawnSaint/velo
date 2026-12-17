//! 系统字体查询与 PDF 子集化服务（#pdf-font-fidelity）。
//!
//! 为什么在 Rust 侧直接子集化而不传完整系统字体给前端：
//!   Windows 微软雅黑 msyh.ttc（18.8MB）两个 face 共享同一张 17.8MB glyf 表，
//!   拆单 face 仍 ~18.7MB；macOS PingFang.ttc ~70MB。在 Rust 侧用 fontdb +
//!   ttf-parser + subsetter 直接按文档字符集子集化，实测 ~1ms、产物 ~30–140KB，
//!   跨 IPC 体积降 ~150 倍，同时一并算出 FontMeta 免前端再跑 opentype.js。
//!
//! 约束：subsetter 产物为最小化 PDF 体积故意移除 cmap 表，仅用于 PDF CIDFontType2
//! 嵌入，不能喂浏览器 @font-face；系统字体的 DOM 预览由前端直接使用本机 font-family。

use std::collections::{HashMap, HashSet};
use std::sync::OnceLock;

use fontdb::{Database, Family, ID, Query, Stretch, Style, Weight};
use serde::Serialize;

use crate::color_fonts::{self, Type3FontData, Type3ResourceCollector};

/// 进程内共享的系统字体数据库（首次调用扫描一次，后续查询 <0.1ms）。
static FONT_DB: OnceLock<Database> = OnceLock::new();

/// 进程内缓存的系统字体清单（首次打开字体设置扫描一次，后续 0ms）。
static SYSTEM_FONT_LIST: OnceLock<Vec<SystemFontInfo>> = OnceLock::new();

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemFontInfo {
    /// 规范字体族名（写入 CSS font-family 与持久化 key）
    pub family: String,
    /// 可选中文/本地化族名（如 "方正小标宋简体"），供中文界面展示与搜索
    #[serde(skip_serializing_if = "Option::is_none")]
    pub localized_name: Option<String>,
    /// 是否包含常规拉丁字母与数字
    pub has_latin: bool,
    /// 是否包含常用汉字（用于过滤中文字体槽位，避免 Windows 列表过长）
    pub has_cjk: bool,
    /// 是否等宽字体（用于过滤等宽字体槽位）
    pub is_mono: bool,
}

fn font_db() -> &'static Database {
    FONT_DB.get_or_init(|| {
        let mut db = Database::new();
        db.load_system_fonts();
        db
    })
}

/// 与前端 `pdfPreview/fontSubset.ts` 的 `FontMeta` 同构。
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemFontMeta {
    pub upem: u16,
    /// 字符（或经 HarfBuzz shaping 的多码点序列，如 👨‍👩‍👧‍👦 / 🇨🇳）→ [子集后新 gid, 1000 单位字宽]
    pub chars: HashMap<String, [u16; 2]>,
    /// 按新 gid 顺序的 1000 单位字宽表（含 gid 0 `.notdef`）
    pub widths: Vec<u16>,
    /// [xMin, yMin, xMax, yMax]（原始 font units）
    pub bbox: [i16; 4],
    pub ascent: i32,
    pub descent: i32,
    pub cap_height: i32,
    pub glyph_count: usize,
    /// GPOS / kern 字距微调表：`"leftNewGid,rightNewGid"` → 1000 单位水平位移差（负值收紧）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub kern: Option<HashMap<String, i16>>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SystemSubsetFont {
    /// 实际命中的系统字体族名（供前端 DOM 预览直接使用）
    pub family: String,
    pub weight: u16,
    pub italic: bool,
    pub meta: SystemFontMeta,
    /// 子集 TTF 字节（base64 编码，几十 KB 级）；纯 Type3 彩色字体时为 None
    #[serde(skip_serializing_if = "Option::is_none")]
    pub ttf_base64: Option<String>,
    /// PDF Type3 彩色字形数据（COLR v0/v1 矢量或 sbix/CBDT 位图）
    #[serde(skip_serializing_if = "Option::is_none")]
    pub type3: Option<Type3FontData>,
}

/// CSS generic family 映射：不直接作为字体名查询；对系统 UI 别名给一个平台合理映射。
fn resolve_family_candidates(name: &str) -> Vec<&str> {
    let trimmed = name.trim().trim_matches(|c| c == '"' || c == '\'').trim();
    if trimmed.is_empty() {
        return vec![];
    }
    match trimmed.to_ascii_lowercase().as_str() {
        "serif" | "sans-serif" | "monospace" | "cursive" | "fantasy" | "ui-serif"
        | "ui-sans-serif" | "ui-rounded" | "math" | "emoji" | "fangsong" => vec![],
        "system-ui" | "-apple-system" | "blinkmacsystemfont" => {
            #[cfg(target_os = "macos")]
            {
                vec!["SF Pro Text", "PingFang SC", "Helvetica Neue"]
            }
            #[cfg(target_os = "windows")]
            {
                vec!["Segoe UI", "Microsoft YaHei"]
            }
            #[cfg(not(any(target_os = "macos", target_os = "windows")))]
            {
                vec!["Noto Sans", "DejaVu Sans"]
            }
        }
        "ui-monospace" => {
            #[cfg(target_os = "macos")]
            {
                vec!["SF Mono", "Menlo"]
            }
            #[cfg(target_os = "windows")]
            {
                vec!["Cascadia Code", "Consolas"]
            }
            #[cfg(not(any(target_os = "macos", target_os = "windows")))]
            {
                vec!["DejaVu Sans Mono", "Liberation Mono"]
            }
        }
        _ => vec![trimmed],
    }
}

/// 跨平台彩色 emoji 字体优先表：兜底阶段先以 `color_only = true` 跑一轮，
/// 确保 ✅ / 🎉 / ⚠(⚠️) / ❤(❤️) 等彩色 emoji 不被单色正文字体或符号字体截胡，
/// 同时不误吞 ①② 等非彩色字符。
const COLOR_EMOJI_PRIORITY: &[&str] = &[
    "Apple Color Emoji",
    "Segoe UI Emoji",
    "Noto Color Emoji",
];

/// 跨平台常见兜底字体优先级（在全库扫描前先查，避免缺字落到冷门或装饰字体）。
const FALLBACK_PRIORITY: &[&str] = &[
    "Microsoft YaHei",
    "PingFang SC",
    "Segoe UI Symbol",
    "Apple Symbols",
    "Cambria",
    "Cambria Math",
    "SimSun",
    "Songti SC",
    "Noto Sans CJK SC",
    "Noto Sans Symbols",
    "Noto Sans Symbols 2",
    "SimSun-ExtB",
    "MingLiU-ExtB",
    "DejaVu Sans",
    "Arial Unicode MS",
];

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    for chunk in bytes.chunks(3) {
        let b0 = chunk[0] as u32;
        let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
        let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
        let triple = (b0 << 16) | (b1 << 8) | b2;
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        out.push(if chunk.len() > 1 {
            TABLE[((triple >> 6) & 0x3F) as usize] as char
        } else {
            '='
        });
        out.push(if chunk.len() > 2 {
            TABLE[(triple & 0x3F) as usize] as char
        } else {
            '='
        });
    }
    out
}

fn round_1000(val: i32, upem: u16) -> i32 {
    if upem == 0 {
        return val;
    }
    ((val as f64) / (upem as f64) * 1000.0).round() as i32
}

/// 用 rustybuzz 为已子集化的拉丁/符号字符对提取 GPOS / kern 水平字距微调（1000 单位）。
fn extract_kerning_pairs(
    data: &[u8],
    face_index: u32,
    face: &ttf_parser::Face<'_>,
    remapper: &subsetter::GlyphRemapper,
    upem: u16,
    kern_pairs: &[String],
) -> Option<HashMap<String, i16>> {
    if kern_pairs.is_empty() || upem == 0 {
        return None;
    }
    let rb_face = rustybuzz::Face::from_slice(data, face_index)?;
    let mut map: HashMap<String, i16> = HashMap::new();

    for pair in kern_pairs {
        let mut it = pair.chars();
        let (Some(c1), Some(c2), None) = (it.next(), it.next(), it.next()) else {
            continue;
        };
        let (Some(g1), Some(g2)) = (face.glyph_index(c1), face.glyph_index(c2)) else {
            continue;
        };
        let (Some(ng1), Some(ng2)) = (remapper.get(g1.0), remapper.get(g2.0)) else {
            continue;
        };
        let mut buf = rustybuzz::UnicodeBuffer::new();
        buf.push_str(pair);
        let output = rustybuzz::shape(&rb_face, &[], buf);
        let infos = output.glyph_infos();
        let positions = output.glyph_positions();
        if infos.len() == 2 && infos[0].glyph_id == g1.0 as u32 && infos[1].glyph_id == g2.0 as u32 {
            let base_adv = face.glyph_hor_advance(g1).unwrap_or(0) as i32;
            let delta = positions[0].x_advance - base_adv;
            if delta != 0 {
                let k1000 = round_1000(delta, upem).clamp(i16::MIN as i32, i16::MAX as i32) as i16;
                if k1000 != 0 {
                    map.insert(format!("{ng1},{ng2}"), k1000);
                }
            }
        }
    }

    if map.is_empty() { None } else { Some(map) }
}

/// 用 rustybuzz 对多码点 emoji 序列（ZWJ 组合 / 国旗 / 肤色修饰 / 按键序列等）做 shaping，
/// 并将命中的彩色字形提取为 Type3 字体（每片最多 255 序列）。
fn extract_shaped_emoji_sequences(
    db: &Database,
    id: ID,
    sequences: &[String],
    preferred_family: Option<&str>,
) -> Vec<SystemSubsetFont> {
    if sequences.is_empty() {
        return Vec::new();
    }
    let Some(info) = db.face(id) else {
        return Vec::new();
    };
    let family_name = preferred_family
        .map(str::to_string)
        .or_else(|| info.families.first().map(|(n, _)| n.clone()))
        .unwrap_or_default();
    let weight = info.weight.0;
    let italic = info.style != Style::Normal;

    let mut outputs: Vec<SystemSubsetFont> = Vec::new();

    db.with_face_data(id, |data, face_index| {
        let Ok(face) = ttf_parser::Face::parse(data, face_index) else {
            return;
        };
        let Some(rb_face) = rustybuzz::Face::from_slice(data, face_index) else {
            return;
        };
        let upem = face.units_per_em();
        if upem == 0 {
            return;
        }

        let bbox = face.global_bounding_box();
        let bbox_arr = [bbox.x_min, bbox.y_min, bbox.x_max, bbox.y_max];
        let ascent = round_1000(face.ascender() as i32, upem);
        let descent = round_1000(face.descender() as i32, upem);
        let cap_height = round_1000(
            face.capital_height().unwrap_or(face.ascender()) as i32,
            upem,
        );

        let mut matched: Vec<(String, Vec<(ttf_parser::GlyphId, i32, i32, i32)>, u16)> = Vec::new();

        for seq in sequences {
            let mut buf = rustybuzz::UnicodeBuffer::new();
            buf.push_str(seq);
            let output = rustybuzz::shape(&rb_face, &[], buf);
            let infos = output.glyph_infos();
            let positions = output.glyph_positions();
            if infos.is_empty() {
                continue;
            }
            // 任何字形落到 .notdef（gid 0）说明该字体不支持此序列，跳过交给下一个候选字体
            if infos.iter().any(|i| i.glyph_id == 0 || i.glyph_id > u16::MAX as u32) {
                continue;
            }
            let glyphs: Vec<(ttf_parser::GlyphId, i32, i32, i32)> = infos
                .iter()
                .zip(positions.iter())
                .map(|(info, pos)| {
                    (
                        ttf_parser::GlyphId(info.glyph_id as u16),
                        pos.x_offset,
                        pos.y_offset,
                        pos.x_advance,
                    )
                })
                .collect();
            if !glyphs.iter().any(|&(gid, _, _, _)| color_fonts::has_color_glyph(&face, gid)) {
                continue;
            }
            let total_adv: i32 = glyphs.iter().map(|g| g.3).sum();
            let adv = if total_adv > 0 { total_adv } else { upem as i32 };
            let w1000 = round_1000(adv, upem).clamp(0, u16::MAX as i32) as u16;
            matched.push((seq.clone(), glyphs, w1000));
        }

        for chunk in matched.chunks(255) {
            let mut res = Type3ResourceCollector::new();
            let mut char_procs: HashMap<u8, String> = HashMap::with_capacity(chunk.len());
            let mut char_map: HashMap<String, [u16; 2]> = HashMap::with_capacity(chunk.len());
            let mut widths: Vec<u16> = vec![0];
            let mut next_code: u8 = 1;

            for (seq, glyphs, w1000) in chunk {
                if let Some(proc_ops) = color_fonts::build_shaped_color_char_proc(
                    &face,
                    glyphs,
                    *w1000,
                    upem,
                    &mut res,
                    encode_base64,
                ) {
                    let code = next_code;
                    next_code = next_code.saturating_add(1);
                    char_procs.insert(code, proc_ops);
                    char_map.insert(seq.clone(), [code as u16, *w1000]);
                    widths.push(*w1000);
                }
            }

            if !char_procs.is_empty() {
                let glyph_count = widths.len();
                outputs.push(SystemSubsetFont {
                    family: family_name.clone(),
                    weight,
                    italic,
                    meta: SystemFontMeta {
                        upem,
                        chars: char_map,
                        widths,
                        bbox: bbox_arr,
                        ascent,
                        descent,
                        cap_height,
                        glyph_count,
                        kern: None,
                    },
                    ttf_base64: None,
                    type3: Some(Type3FontData {
                        char_procs,
                        alphas: res.alphas,
                        soft_masks: res.soft_masks,
                        shadings: res.shadings,
                        images: res.images,
                    }),
                });
            }
        }
    });

    outputs
}

/// 对指定 `ID` 的系统字体按 `chars` 做子集化 / Type3 彩色提取并计算度量。
///
/// 彩色字形（COLR v0/v1 或 sbix/CBDT PNG）与普通单色轮廓字形分离产出：
/// - 彩色字形按最多 255 个/片切分为 Type3 字体（单字节编码 1..=255 + ToUnicode）
/// - 单色轮廓字形走 `subsetter::subset` 产出 CIDFontType2 子集 TTF
/// 若某字形在彩色提取中失败（如损坏表），自动降级回单色轮廓子集化。
fn subset_face_id_multi(
    db: &Database,
    id: ID,
    chars: &[char],
    preferred_family: Option<&str>,
    color_only: bool,
    kern_pairs: &[String],
) -> Vec<SystemSubsetFont> {
    let Some(info) = db.face(id) else {
        return Vec::new();
    };
    let family_name = preferred_family
        .map(str::to_string)
        .or_else(|| info.families.first().map(|(n, _)| n.clone()))
        .unwrap_or_default();
    let weight = info.weight.0;
    let italic = info.style != Style::Normal;

    let mut outputs: Vec<SystemSubsetFont> = Vec::new();

    db.with_face_data(id, |data, face_index| {
        let Ok(face) = ttf_parser::Face::parse(data, face_index) else {
            return;
        };
        let upem = face.units_per_em();
        if upem == 0 {
            return;
        }

        let bbox = face.global_bounding_box();
        let bbox_arr = [bbox.x_min, bbox.y_min, bbox.x_max, bbox.y_max];
        let ascent = round_1000(face.ascender() as i32, upem);
        let descent = round_1000(face.descender() as i32, upem);
        let cap_height = round_1000(
            face.capital_height().unwrap_or(face.ascender()) as i32,
            upem,
        );

        let mut color_matched: Vec<(char, ttf_parser::GlyphId, u16)> = Vec::new();
        let mut mono_matched: Vec<(char, u16)> = Vec::new();

        for &ch in chars {
            let Some(gid) = face.glyph_index(ch) else {
                continue;
            };
            if gid.0 == 0 {
                continue;
            }
            if color_fonts::has_color_glyph(&face, gid) {
                let adv = face.glyph_hor_advance(gid).unwrap_or(upem);
                let w1000 = round_1000(adv as i32, upem).clamp(0, u16::MAX as i32) as u16;
                color_matched.push((ch, gid, w1000));
            } else if !color_only {
                mono_matched.push((ch, gid.0));
            }
        }

        // 1. 彩色字形 → Type3（每片最多 255 个字符）
        if !color_matched.is_empty() {
            for chunk in color_matched.chunks(255) {
                let mut res = Type3ResourceCollector::new();
                let mut char_procs: HashMap<u8, String> = HashMap::with_capacity(chunk.len());
                let mut char_map: HashMap<String, [u16; 2]> = HashMap::with_capacity(chunk.len());
                let mut widths: Vec<u16> = vec![0];
                let mut next_code: u8 = 1;

                for &(ch, gid, w1000) in chunk {
                    if let Some(proc_ops) = color_fonts::build_color_char_proc(
                        &face,
                        gid,
                        w1000,
                        upem,
                        &mut res,
                        encode_base64,
                    ) {
                        let code = next_code;
                        next_code = next_code.saturating_add(1);
                        char_procs.insert(code, proc_ops);
                        char_map.insert(ch.to_string(), [code as u16, w1000]);
                        widths.push(w1000);
                    } else {
                        // 彩色提取失败时降级到单色子集通道
                        mono_matched.push((ch, gid.0));
                    }
                }

                if !char_procs.is_empty() {
                    let glyph_count = widths.len();
                    outputs.push(SystemSubsetFont {
                        family: family_name.clone(),
                        weight,
                        italic,
                        meta: SystemFontMeta {
                            upem,
                            chars: char_map,
                            widths,
                            bbox: bbox_arr,
                            ascent,
                            descent,
                            cap_height,
                            glyph_count,
                            kern: None,
                        },
                        ttf_base64: None,
                        type3: Some(Type3FontData {
                            char_procs,
                            alphas: res.alphas,
                            soft_masks: res.soft_masks,
                            shadings: res.shadings,
                            images: res.images,
                        }),
                    });
                }
            }
        }

        // 2. 单色轮廓字形 → CIDFontType2 子集 TTF
        if color_only || mono_matched.is_empty() {
            return;
        }
        let mut remapper = subsetter::GlyphRemapper::new();
        for &(_, old_gid) in &mono_matched {
            remapper.remap(old_gid);
        }
        if let Some(sp) = face.glyph_index(' ') {
            if sp.0 != 0 {
                remapper.remap(sp.0);
            }
        }

        let Ok(sub_ttf) = subsetter::subset(data, face_index, &remapper) else {
            return;
        };

        let num_glyphs = remapper.num_gids() as usize;
        let mut widths = vec![0u16; num_glyphs];
        for (new_gid, old_gid) in remapper.remapped_gids().enumerate() {
            if new_gid < num_glyphs {
                let adv = face
                    .glyph_hor_advance(ttf_parser::GlyphId(old_gid))
                    .unwrap_or(0);
                let w1000 = round_1000(adv as i32, upem).clamp(0, u16::MAX as i32) as u16;
                widths[new_gid] = w1000;
            }
        }

        let mut char_map = HashMap::with_capacity(mono_matched.len() + 1);
        for (ch, old_gid) in mono_matched {
            if let Some(new_gid) = remapper.get(old_gid) {
                let w = widths.get(new_gid as usize).copied().unwrap_or(0);
                char_map.insert(ch.to_string(), [new_gid, w]);
            }
        }
        if !char_map.contains_key(" ") {
            if let Some(sp) = face.glyph_index(' ') {
                if let Some(new_gid) = remapper.get(sp.0) {
                    let w = widths.get(new_gid as usize).copied().unwrap_or(0);
                    char_map.insert(" ".to_string(), [new_gid, w]);
                }
            }
        }

        let kern = extract_kerning_pairs(data, face_index, &face, &remapper, upem, kern_pairs);

        outputs.push(SystemSubsetFont {
            family: family_name.clone(),
            weight,
            italic,
            meta: SystemFontMeta {
                upem,
                chars: char_map,
                widths,
                bbox: bbox_arr,
                ascent,
                descent,
                cap_height,
                glyph_count: num_glyphs,
                kern,
            },
            ttf_base64: Some(encode_base64(&sub_ttf)),
            type3: None,
        });
    });

    outputs
}

/// 按 CSS 字体族候选列表查找第一个命中的系统字体并按 `chars` 子集化。
#[tauri::command]
pub async fn resolve_and_subset_system_font(
    families: Vec<String>,
    weight: u16,
    italic: bool,
    chars: String,
    kern_pairs: Option<Vec<String>>,
) -> Result<Option<SystemSubsetFont>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let db = font_db();
        let unique_chars: Vec<char> = {
            let mut seen = HashSet::new();
            chars.chars().filter(|c| seen.insert(*c)).collect()
        };
        if unique_chars.is_empty() {
            return None;
        }
        let pairs = kern_pairs.unwrap_or_default();
        let style = if italic { Style::Italic } else { Style::Normal };
        let w = Weight(weight);

        for raw in &families {
            for cand in resolve_family_candidates(raw) {
                let query = Query {
                    families: &[Family::Name(cand)],
                    weight: w,
                    stretch: Stretch::Normal,
                    style,
                };
                if let Some(id) = db.query(&query) {
                    let subs = subset_face_id_multi(db, id, &unique_chars, Some(cand), false, &pairs);
                    if let Some(sub) = subs.into_iter().next() {
                        return Some(sub);
                    }
                }
            }
        }
        None
    })
    .await
    .map_err(|e| format!("ERR_FONT_SUBSET_TASK: {e}"))
}

/// 为主字体栈均未覆盖的剩余字符（及多码点 emoji 序列）查找系统兜底字体并子集化。
///
/// 先按 `COLOR_EMOJI_PRIORITY` 处理多码点序列（rustybuzz shaping）与单码点彩色字形，
/// 再按 `FALLBACK_PRIORITY` 查找常见符号/CJK，剩余字符扫全库常规字重 face。
#[tauri::command]
pub async fn fallback_subset_system_fonts(
    missing_chars: String,
    weight: u16,
    sequences: Option<Vec<String>>,
) -> Result<Vec<SystemSubsetFont>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        let db = font_db();
        let mut remaining: Vec<char> = {
            let mut seen = HashSet::new();
            missing_chars
                .chars()
                .filter(|c| !c.is_whitespace() && seen.insert(*c))
                .collect()
        };
        let mut remaining_seqs: Vec<String> = {
            let mut seen = HashSet::new();
            sequences
                .unwrap_or_default()
                .into_iter()
                .filter(|s| !s.is_empty() && seen.insert(s.clone()))
                .collect()
        };
        if remaining.is_empty() && remaining_seqs.is_empty() {
            return Vec::new();
        }

        let mut out: Vec<SystemSubsetFont> = Vec::new();
        let mut tried_ids: HashSet<ID> = HashSet::new();
        let target_weight = Weight(weight);

        // 0. 优先从系统彩色 emoji 字体提取多码点序列（rustybuzz shaping）与单码点彩色字形
        for &fam in COLOR_EMOJI_PRIORITY {
            if remaining.is_empty() && remaining_seqs.is_empty() {
                break;
            }
            let Some(id) = db.query(&Query {
                families: &[Family::Name(fam)],
                weight: Weight::NORMAL,
                stretch: Stretch::Normal,
                style: Style::Normal,
            }) else {
                continue;
            };
            if !remaining_seqs.is_empty() {
                let seq_subs = extract_shaped_emoji_sequences(db, id, &remaining_seqs, Some(fam));
                for sub in seq_subs {
                    remaining_seqs.retain(|s| !sub.meta.chars.contains_key(s));
                    out.push(sub);
                }
            }
            if !remaining.is_empty() {
                let subs = subset_face_id_multi(db, id, &remaining, Some(fam), true, &[]);
                for sub in subs {
                    remaining.retain(|ch| !sub.meta.chars.contains_key(&ch.to_string()));
                    out.push(sub);
                }
            }
        }

        // 1. 优先查常见符号 / CJK 系统字体
        for &fam in FALLBACK_PRIORITY {
            if remaining.is_empty() {
                break;
            }
            let id = db
                .query(&Query {
                    families: &[Family::Name(fam)],
                    weight: target_weight,
                    stretch: Stretch::Normal,
                    style: Style::Normal,
                })
                .or_else(|| {
                    db.query(&Query {
                        families: &[Family::Name(fam)],
                        weight: Weight::NORMAL,
                        stretch: Stretch::Normal,
                        style: Style::Normal,
                    })
                });
            let Some(id) = id else { continue };
            if !tried_ids.insert(id) {
                continue;
            }
            let subs = subset_face_id_multi(db, id, &remaining, Some(fam), false, &[]);
            for sub in subs {
                remaining.retain(|ch| !sub.meta.chars.contains_key(&ch.to_string()));
                out.push(sub);
            }
        }

        // 2. 仍有未覆盖字符时扫全库常规 face
        if !remaining.is_empty() {
            let candidate_ids: Vec<ID> = db
                .faces()
                .filter(|f| f.style == Style::Normal && (f.weight == Weight::NORMAL || f.weight == target_weight))
                .map(|f| f.id)
                .collect();

            for id in candidate_ids {
                if remaining.is_empty() {
                    break;
                }
                if !tried_ids.insert(id) {
                    continue;
                }
                let subs = subset_face_id_multi(db, id, &remaining, None, false, &[]);
                for sub in subs {
                    remaining.retain(|ch| !sub.meta.chars.contains_key(&ch.to_string()));
                    out.push(sub);
                }
            }
        }

        out
    })
    .await
    .map_err(|e| format!("ERR_FONT_FALLBACK_TASK: {e}"))
}

fn is_ignored_system_family(family: &str) -> bool {
    let trimmed = family.trim();
    if trimmed.is_empty() || trimmed.starts_with('@') || trimmed.starts_with('.') {
        return true;
    }
    let lower = trimmed.to_ascii_lowercase();
    const IGNORED_EXACT: &[&str] = &[
        "symbol",
        "marlett",
        "webdings",
        "wingdings",
        "wingdings 2",
        "wingdings 3",
        "mt extra",
        "cambria math",
        "apple symbols",
        "apple color emoji",
        "segoe ui emoji",
        "segoe ui symbol",
        "segoe mdl2 assets",
        "segoe fluent icons",
        "holomdl2 assets",
        "noto color emoji",
        "noto emoji",
        "noto sans symbols",
        "noto sans symbols 2",
        // Windows 系统界面专用紧凑变体（与正文版重复，不适合正文排版）
        "microsoft yahei ui",
        "microsoft jhenghei ui",
        "ms ui gothic",
        "yu gothic ui",
    ];
    if IGNORED_EXACT.contains(&lower.as_str()) {
        return true;
    }
    lower.contains("wingdings")
        || lower.contains("webdings")
        || lower.contains("bookshelf symbol")
        || lower.contains("color emoji")
        || lower.contains("-extb")
        || lower.contains("-extg")
        || lower.contains("_extb")
        || lower.ends_with(" symbols")
        || lower.ends_with(" mdl2 assets")
        || lower.ends_with(" fluent icons")
}

/// 东亚字体默认不当作编程等宽字体（Windows 幼圆/隶书/新宋体/MS Gothic 的 post.isFixedPitch=1），
/// 仅明确带编程等宽命名的东亚字体（如 Sarasa Mono SC / 等距更纱黑体）允许进入等宽列表。
fn is_explicit_cjk_mono_family(family: &str) -> bool {
    let lower = family.to_ascii_lowercase();
    lower.contains("mono")
        || lower.contains("code")
        || lower.contains("console")
        || lower.contains("sarasa")
        || family.contains("等宽")
        || family.contains("等距")
        || family.contains("更纱")
}

fn has_visible_glyph(ttf: &ttf_parser::Face<'_>, ch: char) -> bool {
    ttf.glyph_index(ch)
        .and_then(|gid| ttf.glyph_bounding_box(gid))
        .is_some()
}

/// CJK 同族地区变体后缀及优先级（越小越优先保留：简体 > 繁体 > 港澳 > 日 > 韩 > 旧编码）。
const CJK_REGION_SUFFIXES: &[(&str, u8)] = &[
    (" tw mbe", 9),
    ("-tw mbe", 9),
    (" sc", 1),
    ("-sc", 1),
    (" cn", 2),
    ("-cn", 2),
    (" gb", 3),
    ("-gb", 3),
    (" tc", 4),
    ("-tc", 4),
    (" tw", 5),
    ("-tw", 5),
    (" hk", 6),
    ("-hk", 6),
    (" hc", 6),
    ("-hc", 6),
    (" jp", 7),
    ("-jp", 7),
    (" kr", 8),
    ("-kr", 8),
    (" cl", 10),
    ("-cl", 10),
    (" j", 11),
    (" k", 11),
];

fn cjk_region_base_and_rank(family: &str) -> (String, u8) {
    let lower = family.trim().to_ascii_lowercase();
    for &(suffix, rank) in CJK_REGION_SUFFIXES {
        if let Some(base) = lower.strip_suffix(suffix) {
            let trimmed = base.trim();
            if !trimmed.is_empty() {
                return (trimmed.to_string(), rank);
            }
        }
    }
    (lower, 0)
}

/// 系统字体去重：
/// 1. 同族 CJK 地区变体（如 Noto Sans/Serif/Mono CJK SC/TC/HK/JP/KR、AR PL UKai/UMing CN/HK/TW/TW MBE、
///    PingFang SC/TC/HK 等）按地区优先级折叠为单条代表字体，避免下拉列表出现大量重复项。
/// 2. 等宽字体若同时存在 `<Base> Mono` 与 `<Base> Sans Mono`（如 Noto Mono / Noto Sans Mono、
///    Ubuntu Mono / Ubuntu Sans Mono），保留较新的 `<Base> Sans Mono`。
fn dedupe_system_fonts(fonts: Vec<SystemFontInfo>) -> Vec<SystemFontInfo> {
    // 1. 折叠 CJK 同族地区变体
    let mut non_cjk: Vec<SystemFontInfo> = Vec::with_capacity(fonts.len());
    let mut cjk_best: HashMap<String, (u8, SystemFontInfo)> = HashMap::new();

    for font in fonts {
        if !font.has_cjk {
            non_cjk.push(font);
            continue;
        }
        let (base, rank) = cjk_region_base_and_rank(&font.family);
        match cjk_best.get_mut(&base) {
            Some((best_rank, best_font)) => {
                if rank < *best_rank
                    || (rank == *best_rank
                        && font.family.to_ascii_lowercase()
                            < best_font.family.to_ascii_lowercase())
                {
                    *best_rank = rank;
                    *best_font = font;
                }
            }
            None => {
                cjk_best.insert(base, (rank, font));
            }
        }
    }

    let mut merged = non_cjk;
    merged.extend(cjk_best.into_values().map(|(_, f)| f));

    // 2. 折叠同族 `<Base> Mono` / `<Base> Sans Mono` 重复等宽字体
    let sans_mono_bases: HashSet<String> = merged
        .iter()
        .filter(|f| f.is_mono)
        .filter_map(|f| {
            let lower = f.family.trim().to_ascii_lowercase();
            lower
                .strip_suffix(" sans mono")
                .map(str::trim)
                .filter(|b| !b.is_empty())
                .map(str::to_string)
        })
        .collect();

    merged.retain(|f| {
        if !f.is_mono {
            return true;
        }
        let lower = f.family.trim().to_ascii_lowercase();
        if let Some(base) = lower.strip_suffix(" mono").map(str::trim) {
            if sans_mono_bases.contains(base) {
                return false;
            }
        }
        true
    });

    merged.sort_by(|a, b| a.family.to_ascii_lowercase().cmp(&b.family.to_ascii_lowercase()));
    merged
}

/// 枚举本机已安装字体并按拉丁 / CJK / 等宽分类，供设置页字体下拉使用。
fn collect_system_fonts(db: &Database) -> Vec<SystemFontInfo> {
    struct Entry {
        family: String,
        localized_name: Option<String>,
        is_mono: bool,
        rep_id: ID,
        rep_score: u16,
    }

    let mut by_key: HashMap<String, Entry> = HashMap::new();

    for face in db.faces() {
        let Some((primary, _)) = face.families.first() else {
            continue;
        };
        if is_ignored_system_family(primary) {
            continue;
        }
        let key = primary.to_ascii_lowercase();
        // 优先挑选 Normal / 400 的 face 做 cmap 采样
        let score = if face.style == Style::Normal {
            face.weight.0.abs_diff(400)
        } else {
            1000 + face.weight.0.abs_diff(400)
        };
        // 提取中文/非 ASCII 别名作为本地化显示名（如 Windows 中文字体的中文名称）
        let localized = face.families.iter().skip(1).find_map(|(name, _)| {
            let trimmed = name.trim();
            if !trimmed.is_empty()
                && !trimmed.is_ascii()
                && !trimmed.starts_with('@')
                && trimmed != primary
            {
                Some(trimmed.to_string())
            } else {
                None
            }
        });

        match by_key.get_mut(&key) {
            Some(existing) => {
                existing.is_mono |= face.monospaced;
                if existing.localized_name.is_none() && localized.is_some() {
                    existing.localized_name = localized;
                }
                if score < existing.rep_score {
                    existing.rep_id = face.id;
                    existing.rep_score = score;
                }
            }
            None => {
                by_key.insert(
                    key,
                    Entry {
                        family: primary.clone(),
                        localized_name: localized,
                        is_mono: face.monospaced,
                        rep_id: face.id,
                        rep_score: score,
                    },
                );
            }
        }
    }

    let mut result: Vec<SystemFontInfo> = Vec::with_capacity(by_key.len());
    for entry in by_key.into_values() {
        let coverage = db.with_face_data(entry.rep_id, |data, face_index| {
            let Ok(ttf) = ttf_parser::Face::parse(data, face_index) else {
                return (false, false, false);
            };
            // 同时校验通用汉字与高频简体特有字及可见轮廓，筛掉纯日/韩字体与空白占位字体
            let has_cjk = has_visible_glyph(&ttf, '中')
                && has_visible_glyph(&ttf, '为')
                && ttf.glyph_index('永').is_some()
                && ttf.glyph_index('这').is_some()
                && ttf.glyph_index('说').is_some();
            let has_east_asian = has_cjk
                || ttf.glyph_index('中').is_some()
                || ttf.glyph_index('あ').is_some()
                || ttf.glyph_index('가').is_some();
            let has_visible_latin = has_visible_glyph(&ttf, 'A')
                && has_visible_glyph(&ttf, 'a')
                && has_visible_glyph(&ttf, '0');
            // 西文标记排除东亚字体，避免日/韩/中文字体混入西文字体下拉
            let has_latin = !has_east_asian && has_visible_latin;
            // 真等宽校验：拉丁可见 + 半角 'i' 与 'W' 等宽，且排除老式中文/日文非编程字体（幼圆/隶书/新宋体/MS Gothic）
            let true_latin_mono = entry.is_mono
                && has_visible_latin
                && match (
                    ttf.glyph_index('i').and_then(|g| ttf.glyph_hor_advance(g)),
                    ttf.glyph_index('W').and_then(|g| ttf.glyph_hor_advance(g)),
                ) {
                    (Some(wi), Some(ww)) => wi > 0 && wi == ww,
                    _ => false,
                }
                && (!has_east_asian || is_explicit_cjk_mono_family(&entry.family));
            (has_latin, has_cjk, true_latin_mono)
        });
        let (has_latin, has_cjk, is_mono) = coverage.unwrap_or((false, false, false));
        if !has_latin && !has_cjk && !is_mono {
            continue;
        }
        result.push(SystemFontInfo {
            family: entry.family,
            localized_name: entry.localized_name,
            has_latin,
            has_cjk,
            is_mono,
        });
    }

    dedupe_system_fonts(result)
}

/// 枚举本机已安装的系统字体清单（带进程级缓存，不阻塞主线程）。
#[tauri::command]
pub async fn list_system_fonts() -> Result<Vec<SystemFontInfo>, String> {
    if let Some(cached) = SYSTEM_FONT_LIST.get() {
        return Ok(cached.clone());
    }
    tauri::async_runtime::spawn_blocking(|| {
        let list = SYSTEM_FONT_LIST.get_or_init(|| collect_system_fonts(font_db()));
        list.clone()
    })
    .await
    .map_err(|e| format!("ERR_LIST_SYSTEM_FONTS: {e}"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn dedupe_system_fonts_collapses_cjk_regional_and_sans_mono_duplicates() {
        let mk = |family: &str, has_latin: bool, has_cjk: bool, is_mono: bool| SystemFontInfo {
            family: family.to_string(),
            localized_name: None,
            has_latin,
            has_cjk,
            is_mono,
        };

        let input = vec![
            // Linux AR PL 地区变体
            mk("AR PL UKai TW MBE", false, true, false),
            mk("AR PL UKai HK", false, true, false),
            mk("AR PL UKai TW", false, true, false),
            mk("AR PL UKai CN", false, true, false),
            mk("AR PL UMing TW MBE", false, true, false),
            mk("AR PL UMing CN", false, true, false),
            // Linux Noto CJK 地区变体
            mk("Noto Sans CJK HK", false, true, false),
            mk("Noto Sans CJK JP", false, true, false),
            mk("Noto Sans CJK KR", false, true, false),
            mk("Noto Sans CJK SC", false, true, false),
            mk("Noto Sans CJK TC", false, true, false),
            mk("Noto Sans Mono CJK HK", false, true, true),
            mk("Noto Sans Mono CJK JP", false, true, true),
            mk("Noto Sans Mono CJK KR", false, true, true),
            mk("Noto Sans Mono CJK SC", false, true, true),
            mk("Noto Sans Mono CJK TC", false, true, true),
            mk("Noto Serif CJK HK", false, true, false),
            mk("Noto Serif CJK JP", false, true, false),
            mk("Noto Serif CJK KR", false, true, false),
            mk("Noto Serif CJK SC", false, true, false),
            mk("Noto Serif CJK TC", false, true, false),
            // 非地区重复项应保留
            mk("Droid Sans Fallback", false, true, false),
            // 等宽 <Base> Mono vs <Base> Sans Mono
            mk("Noto Mono", true, false, true),
            mk("Noto Sans Mono", true, false, true),
            mk("Ubuntu Mono", true, false, true),
            mk("Ubuntu Sans Mono", true, false, true),
            // 无对应 Sans Mono 的独立等宽字体应保留
            mk("Liberation Mono", true, false, true),
        ];

        let out = dedupe_system_fonts(input);
        let families: Vec<&str> = out.iter().map(|f| f.family.as_str()).collect();
        assert_eq!(
            families,
            vec![
                "AR PL UKai CN",
                "AR PL UMing CN",
                "Droid Sans Fallback",
                "Liberation Mono",
                "Noto Sans CJK SC",
                "Noto Sans Mono",
                "Noto Sans Mono CJK SC",
                "Noto Serif CJK SC",
                "Ubuntu Sans Mono",
            ]
        );
    }

    #[test]
    fn encode_base64_matches_rfc4648() {
        assert_eq!(encode_base64(b""), "");
        assert_eq!(encode_base64(b"f"), "Zg==");
        assert_eq!(encode_base64(b"fo"), "Zm8=");
        assert_eq!(encode_base64(b"foo"), "Zm9v");
        assert_eq!(encode_base64(b"foobar"), "Zm9vYmFy");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_msyh_and_fallback_cover_circled_and_check() {
        let db = font_db();
        let id = db
            .query(&Query {
                families: &[Family::Name("Microsoft YaHei")],
                weight: Weight::NORMAL,
                stretch: Stretch::Normal,
                style: Style::Normal,
            })
            .expect("Windows should have Microsoft YaHei");
        let chars: Vec<char> = "你好世界①②ABC".chars().collect();
        let subs = subset_face_id_multi(db, id, &chars, Some("Microsoft YaHei"), false, &[]);
        assert_eq!(subs.len(), 1);
        let sub = &subs[0];
        assert!(sub.meta.chars.contains_key("①"));
        assert!(sub.meta.chars.contains_key("②"));
        assert!(sub.meta.chars.contains_key("你"));
        assert!(sub.meta.glyph_count > 5);
        assert!(sub.ttf_base64.as_deref().is_some_and(|s| !s.is_empty()));
        assert!(sub.type3.is_none());

        // ✅ 🎉 🔥 ⚠ 应由 Segoe UI Emoji 产出 Type3 彩色字形（color_only 不误吞 ①②）
        assert!(!sub.meta.chars.contains_key("✅"));
        let emoji_id = db
            .query(&Query {
                families: &[Family::Name("Segoe UI Emoji")],
                weight: Weight::NORMAL,
                stretch: Stretch::Normal,
                style: Style::Normal,
            })
            .expect("Windows should have Segoe UI Emoji");
        let emoji_chars: Vec<char> = "✅🎉🔥⚠😅①".chars().collect();
        let emoji_subs = subset_face_id_multi(db, emoji_id, &emoji_chars, Some("Segoe UI Emoji"), true, &[]);
        assert_eq!(emoji_subs.len(), 1);
        let emoji_sub = &emoji_subs[0];
        assert!(emoji_sub.ttf_base64.is_none());
        assert!(!emoji_sub.meta.chars.contains_key("①"));
        let t3 = emoji_sub.type3.as_ref().expect("Segoe UI Emoji should produce Type3 color glyphs");
        assert!(
            !t3.soft_masks.is_empty(),
            "COLR v1 alpha gradients in 😅 should produce Luminosity soft masks"
        );
        for ch in ["✅", "🎉", "🔥", "⚠", "😅"] {
            let [code, w] = emoji_sub.meta.chars[ch];
            assert!(code >= 1 && code <= 255);
            assert!(w > 0);
            let ops = t3.char_procs.get(&(code as u8)).expect("char_proc missing");
            assert!(ops.contains(" d0\n"), "CharProc must start with d0: {ops}");
            assert!(
                ops.contains(" rg\n") || ops.contains(" sh\n"),
                "Color emoji CharProc must emit color/shading ops: {ops}"
            );
        }

        // HarfBuzz (rustybuzz) shaping：ZWJ 组合 / 肤色修饰 / 按键序列 / 彩虹旗
        let seqs: Vec<String> = ["👨‍👩‍👧‍👦", "👨‍💻", "👍🏽", "1️⃣", "🏳️‍🌈"]
            .into_iter()
            .map(String::from)
            .collect();
        let seq_subs = extract_shaped_emoji_sequences(db, emoji_id, &seqs, Some("Segoe UI Emoji"));
        assert_eq!(seq_subs.len(), 1);
        let seq_sub = &seq_subs[0];
        let seq_t3 = seq_sub.type3.as_ref().expect("shaped emoji sequences should produce Type3");
        for s in &seqs {
            let [code, w] = seq_sub.meta.chars[s];
            assert!(code >= 1 && code <= 255);
            assert!(w > 0);
            let ops = seq_t3.char_procs.get(&(code as u8)).expect("seq char_proc missing");
            assert!(ops.contains(" d0\n"));
        }

        // GPOS kerning：Segoe UI 对 AV / To 应提取出负字距微调
        let segoe_id = db
            .query(&Query {
                families: &[Family::Name("Segoe UI")],
                weight: Weight::NORMAL,
                stretch: Stretch::Normal,
                style: Style::Normal,
            })
            .expect("Windows should have Segoe UI");
        let kern_chars: Vec<char> = "AVToWa".chars().collect();
        let kern_pairs = vec!["AV".to_string(), "To".to_string(), "Wa".to_string()];
        let segoe_subs = subset_face_id_multi(db, segoe_id, &kern_chars, Some("Segoe UI"), false, &kern_pairs);
        assert_eq!(segoe_subs.len(), 1);
        let kern_map = segoe_subs[0].meta.kern.as_ref().expect("Segoe UI should have kerning pairs for AV/To/Wa");
        assert!(kern_map.values().any(|&v| v < 0), "expected negative kerning: {kern_map:?}");
    }

    #[cfg(target_os = "windows")]
    #[test]
    fn windows_list_system_fonts_filters_and_classifies() {
        let list = collect_system_fonts(font_db());
        assert!(!list.is_empty());
        // 不应包含 @ 竖排字体、符号字体、ExtB/ExtG 补字库或 Windows UI 紧凑变体
        assert!(!list.iter().any(|f| f.family.starts_with('@')));
        assert!(!list.iter().any(|f| f.family.eq_ignore_ascii_case("Wingdings")));
        assert!(!list.iter().any(|f| f.family.eq_ignore_ascii_case("Microsoft YaHei UI")));
        assert!(!list.iter().any(|f| f.family.eq_ignore_ascii_case("MS UI Gothic")));
        assert!(!list.iter().any(|f| f.family.to_ascii_lowercase().contains("-extb")));
        assert!(!list.iter().any(|f| f.family.to_ascii_lowercase().contains("-extg")));

        // 老式中文/日文字体不应被归类为等宽代码字体
        for name in ["YouYuan", "LiSu", "NSimSun", "MS Gothic"] {
            if let Some(f) = list.iter().find(|f| f.family.eq_ignore_ascii_case(name)) {
                assert!(!f.is_mono, "{name} should not be classified as monospace code font");
            }
        }

        // 纯日文字体（如 MS Gothic）不应被归类为 has_cjk 简体中文字体
        if let Some(ms_gothic) = list.iter().find(|f| f.family.eq_ignore_ascii_case("MS Gothic")) {
            assert!(!ms_gothic.has_cjk, "MS Gothic should not be classified as simplified CJK");
        }

        let yahei = list
            .iter()
            .find(|f| f.family.eq_ignore_ascii_case("Microsoft YaHei"))
            .expect("Windows should list Microsoft YaHei");
        assert!(yahei.has_cjk);

        let consolas = list
            .iter()
            .find(|f| f.family.eq_ignore_ascii_case("Consolas"))
            .expect("Windows should list Consolas");
        assert!(consolas.is_mono);
        assert!(consolas.has_latin);
    }
}
