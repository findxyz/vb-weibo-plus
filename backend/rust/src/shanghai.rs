use std::fmt::Write;
use std::sync::LazyLock;

use jiff::{
    Timestamp, ZonedDateTime,
    civil::{Date, DateTime},
    tz::{AmbiguousOffset, TimeZone},
};

const SHANGHAI_OFFSET_MS: i64 = 8 * 3_600_000;
const MS_PER_DAY: i64 = 86_400_000;
const FIXED_UTC8_SINCE_MS: i64 = 694_224_000_000;

static SHANGHAI: LazyLock<TimeZone> =
    LazyLock::new(|| TimeZone::get("Asia/Shanghai").expect("bundled Asia/Shanghai time zone"));

pub fn local_time(milliseconds: i64) -> Option<ZonedDateTime> {
    Timestamp::from_millisecond(milliseconds)
        .ok()
        .map(|timestamp| timestamp.to_zoned_datetime(SHANGHAI.clone()))
}

pub fn milliseconds(time: DateTime) -> Option<i64> {
    let timestamp = SHANGHAI.to_ambiguous_timestamp(time);
    if matches!(timestamp.offset(), AmbiguousOffset::Gap { .. }) {
        return None;
    }
    timestamp.earlier().ok().map(Timestamp::as_millisecond)
}

pub fn start_of_day(date: Date) -> Option<i64> {
    milliseconds(date.at(0, 0, 0, 0))
}

pub fn format_datetime(milliseconds: i64) -> String {
    if milliseconds >= FIXED_UTC8_SINCE_MS {
        let local_ms = milliseconds.saturating_add(SHANGHAI_OFFSET_MS);
        let day = local_ms.div_euclid(MS_PER_DAY);
        let rem_ms = local_ms.rem_euclid(MS_PER_DAY);
        let total_secs = rem_ms / 1000;
        let hour = total_secs / 3600;
        let minute = (total_secs % 3600) / 60;
        let second = total_secs % 60;
        let (year, month, day_of_month) = civil_from_days(day);
        let mut out = String::with_capacity(19);
        let _ = write!(
            out,
            "{year:04}-{month:02}-{day_of_month:02} {hour:02}:{minute:02}:{second:02}"
        );
        return out;
    }
    local_time(milliseconds)
        .map(|time| time.strftime("%Y-%m-%d %H:%M:%S").to_string())
        .unwrap_or_default()
}

pub fn format_date_from_day(day: i64) -> String {
    let (year, month, day_of_month) = civil_from_days(day);
    let mut out = String::with_capacity(10);
    let _ = write!(out, "{year:04}-{month:02}-{day_of_month:02}");
    out
}

pub fn day_index(milliseconds: i64) -> Option<i64> {
    if milliseconds >= FIXED_UTC8_SINCE_MS {
        return Some(
            milliseconds
                .saturating_add(SHANGHAI_OFFSET_MS)
                .div_euclid(MS_PER_DAY),
        );
    }
    let zoned = local_time(milliseconds)?;
    let date = zoned.date();
    Some(days_from_civil(
        i64::from(date.year()),
        i64::from(date.month()),
        i64::from(date.day()),
    ))
}

fn civil_from_days(days: i64) -> (i64, u32, u32) {
    let shifted = days + 719_468;
    let era = if shifted >= 0 {
        shifted
    } else {
        shifted - 146_096
    } / 146_097;
    let doe = (shifted - era * 146_097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146_096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = y + i64::from(m <= 2);
    (year, m as u32, d as u32)
}

fn days_from_civil(year: i64, month: i64, day: i64) -> i64 {
    let y = year - i64::from(month <= 2);
    let era = if y >= 0 { y } else { y - 399 } / 400;
    let yoe = y - era * 400;
    let m_shifted = if month > 2 { month - 3 } else { month + 9 };
    let doy = (153 * m_shifted + 2) / 5 + day - 1;
    let doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
    era * 146_097 + doe - 719_468
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn local_time_rejects_a_gap_and_chooses_the_earlier_instant_in_a_fold() {
        let gap = DateTime::constant(1991, 4, 14, 2, 30, 0, 0);
        let fold = DateTime::constant(1991, 9, 15, 1, 30, 0, 0);
        let earlier = Timestamp::strptime("%Y-%m-%d %H:%M %z", "1991-09-15 01:30 +0900").unwrap();

        assert_eq!(milliseconds(gap), None);
        assert_eq!(milliseconds(fold), Some(earlier.as_millisecond()));
    }

    #[test]
    fn fast_formatters_match_zoned_shanghai_output() {
        for sample in [
            1_766_000_000_000_i64,
            1_700_000_000_000_i64,
            1_577_836_800_000_i64,
            694_224_000_000_i64,
            684_865_800_000_i64,
        ] {
            let expected = local_time(sample)
                .unwrap()
                .strftime("%Y-%m-%d %H:%M:%S")
                .to_string();
            assert_eq!(format_datetime(sample), expected);
            let expected_date = &expected[..10];
            assert_eq!(
                format_date_from_day(day_index(sample).unwrap()),
                expected_date
            );
        }
    }
}
