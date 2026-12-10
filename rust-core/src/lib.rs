use wasm_bindgen::prelude::*;

#[inline]
fn clamp_u8(v: f32) -> u8 {
    v.round().clamp(0.0, 255.0) as u8
}

fn grayscale_rgba(rgba: &[u8], n: usize) -> Vec<f32> {
    let mut gray = vec![0.0_f32; n];
    for i in 0..n {
        let j = i * 4;
        gray[i] = 0.299 * rgba[j] as f32
            + 0.587 * rgba[j + 1] as f32
            + 0.114 * rgba[j + 2] as f32;
    }
    gray
}

fn box_mean(src: &[f32], w: usize, h: usize, radius: usize) -> Vec<f32> {
    let stride = w + 1;
    let mut integral = vec![0.0_f64; stride * (h + 1)];
    for y in 0..h {
        let mut row = 0.0_f64;
        for x in 0..w {
            row += src[y * w + x] as f64;
            let idx = (y + 1) * stride + x + 1;
            integral[idx] = integral[y * stride + x + 1] + row;
        }
    }

    let mut out = vec![0.0_f32; w * h];
    for y in 0..h {
        let y0 = y.saturating_sub(radius);
        let y1 = (y + radius + 1).min(h);
        for x in 0..w {
            let x0 = x.saturating_sub(radius);
            let x1 = (x + radius + 1).min(w);
            let sum = integral[y1 * stride + x1]
                - integral[y0 * stride + x1]
                - integral[y1 * stride + x0]
                + integral[y0 * stride + x0];
            let count = ((x1 - x0) * (y1 - y0)).max(1) as f64;
            out[y * w + x] = (sum / count) as f32;
        }
    }
    out
}

fn local_background(gray: &[f32], w: usize, h: usize, radius: usize) -> Vec<f32> {
    let factor = (radius / 4).max(1);
    let sw = (w + factor - 1) / factor;
    let sh = (h + factor - 1) / factor;
    let mut small = vec![0.0_f32; sw * sh];

    for y in 0..sh {
        for x in 0..sw {
            let mut sum = 0.0_f32;
            let mut count = 0usize;
            for dy in 0..factor {
                let py = y * factor + dy;
                if py >= h { break; }
                for dx in 0..factor {
                    let px = x * factor + dx;
                    if px >= w { break; }
                    sum += gray[py * w + px];
                    count += 1;
                }
            }
            small[y * sw + x] = sum / count.max(1) as f32;
        }
    }

    let small_radius = ((radius as f32 / factor as f32).round() as usize).max(1);
    let first = box_mean(&small, sw, sh, small_radius);
    let blurred = box_mean(&first, sw, sh, small_radius);
    let mut out = vec![0.0_f32; w * h];

    for y in 0..h {
        let fy = (((y as f32 + 0.5) / factor as f32) - 0.5)
            .clamp(0.0, (sh - 1) as f32);
        let y0 = fy.floor() as usize;
        let y1 = (y0 + 1).min(sh - 1);
        let ty = fy - y0 as f32;
        for x in 0..w {
            let fx = (((x as f32 + 0.5) / factor as f32) - 0.5)
                .clamp(0.0, (sw - 1) as f32);
            let x0 = fx.floor() as usize;
            let x1 = (x0 + 1).min(sw - 1);
            let tx = fx - x0 as f32;
            let top = blurred[y0 * sw + x0] * (1.0 - tx)
                + blurred[y0 * sw + x1] * tx;
            let bottom = blurred[y1 * sw + x0] * (1.0 - tx)
                + blurred[y1 * sw + x1] * tx;
            out[y * w + x] = top * (1.0 - ty) + bottom * ty;
        }
    }
    out
}

/// Local-background-normalized grayscale image used by the Tesseract fallback.
/// Output is one byte per pixel: dark ink on a white background.
#[wasm_bindgen(js_name = localContrastRgba)]
pub fn local_contrast_rgba(
    rgba: &[u8],
    width: u32,
    height: u32,
    radius: u32,
    gain: f32,
) -> Vec<u8> {
    let w = width as usize;
    let h = height as usize;
    let n = w.saturating_mul(h);
    if w == 0 || h == 0 || rgba.len() < n.saturating_mul(4) {
        return Vec::new();
    }
    let gray = grayscale_rgba(rgba, n);
    let bg = local_background(&gray, w, h, radius.max(1) as usize);
    let mut out = vec![255u8; n];
    for i in 0..n {
        out[i] = clamp_u8(255.0 - ((gray[i] - bg[i]).abs() * gain).clamp(0.0, 255.0));
    }
    out
}

/// Convert RGBA pixels to planar CHW float input for PP-OCR.
/// norm: 0 = [0,1], 1 = ImageNet, 2 = [-1,1].
#[wasm_bindgen(js_name = rgbaToTensor)]
pub fn rgba_to_tensor(
    rgba: &[u8],
    width: u32,
    height: u32,
    norm: u8,
    bgr: bool,
) -> Vec<f32> {
    let w = width as usize;
    let h = height as usize;
    let n = w.saturating_mul(h);
    if w == 0 || h == 0 || rgba.len() < n.saturating_mul(4) {
        return Vec::new();
    }
    let (mean, std) = match norm {
        1 => ([0.485_f32, 0.456, 0.406], [0.229_f32, 0.224, 0.225]),
        2 => ([0.5_f32; 3], [0.5_f32; 3]),
        _ => ([0.0_f32; 3], [1.0_f32; 3]),
    };
    let order = if bgr { [2usize, 1, 0] } else { [0usize, 1, 2] };
    let mut out = vec![0.0_f32; n * 3];
    for c in 0..3 {
        let source_channel = order[c];
        let base = c * n;
        let m = mean[c];
        let s = std[c];
        for i in 0..n {
            let value = rgba[i * 4 + source_channel] as f32 / 255.0;
            out[base + i] = (value - m) / s;
        }
    }
    out
}

/// 8-connected component labeling over a probability map.
/// Flat output groups six f32 values per component: x0,y0,x1,y1,area,mean_score.
#[wasm_bindgen(js_name = connectedComponents)]
pub fn connected_components(
    probability: &[f32],
    width: u32,
    height: u32,
    threshold: f32,
) -> Vec<f32> {
    let w = width as usize;
    let h = height as usize;
    let n = w.saturating_mul(h);
    if w == 0 || h == 0 || probability.len() < n {
        return Vec::new();
    }
    let mut seen = vec![0u8; n];
    let mut stack: Vec<usize> = Vec::with_capacity(256);
    let mut output = Vec::<f32>::new();

    for start in 0..n {
        if seen[start] != 0 || probability[start] <= threshold { continue; }
        seen[start] = 1;
        stack.push(start);
        let mut x0 = w;
        let mut y0 = h;
        let mut x1 = 0usize;
        let mut y1 = 0usize;
        let mut area = 0usize;
        let mut sum = 0.0_f64;

        while let Some(pos) = stack.pop() {
            let x = pos % w;
            let y = pos / w;
            area += 1;
            sum += probability[pos] as f64;
            x0 = x0.min(x);
            y0 = y0.min(y);
            x1 = x1.max(x);
            y1 = y1.max(y);

            let min_y = y.saturating_sub(1);
            let max_y = (y + 1).min(h - 1);
            let min_x = x.saturating_sub(1);
            let max_x = (x + 1).min(w - 1);
            for ny in min_y..=max_y {
                for nx in min_x..=max_x {
                    let q = ny * w + nx;
                    if seen[q] == 0 && probability[q] > threshold {
                        seen[q] = 1;
                        stack.push(q);
                    }
                }
            }
        }

        output.extend_from_slice(&[
            x0 as f32,
            y0 as f32,
            (x1 + 1) as f32,
            (y1 + 1) as f32,
            area as f32,
            (sum / area.max(1) as f64) as f32,
        ]);
    }
    output
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tensor_is_planar_and_bgr() {
        let rgba = [255, 0, 0, 255];
        let out = rgba_to_tensor(&rgba, 1, 1, 0, true);
        assert_eq!(out, vec![0.0, 0.0, 1.0]);
    }

    #[test]
    fn connected_component_returns_half_open_bounds() {
        let map = [0.0, 0.9, 0.0, 0.8];
        let out = connected_components(&map, 2, 2, 0.5);
        assert_eq!(out.len(), 6);
        assert_eq!(&out[0..4], &[1.0, 0.0, 2.0, 2.0]);
        assert_eq!(out[4], 2.0);
    }

    #[test]
    fn local_contrast_keeps_output_shape() {
        let rgba = vec![255u8; 8 * 6 * 4];
        let out = local_contrast_rgba(&rgba, 8, 6, 2, 2.2);
        assert_eq!(out.len(), 48);
    }
}
