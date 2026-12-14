//! Calendar recurrence uses the selected wall clock, including local DST transitions.
use chrono::{
    DateTime, Datelike, FixedOffset, Local, NaiveDate, NaiveTime, TimeZone, Utc, Weekday,
};
use hm_core::{Error, Result};
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Repeat {
    Once,
    Daily,
    Weekdays,
    Weekly,
}

#[derive(Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct Calendar {
    pub repeat: Repeat,
    pub date: NaiveDate,
    pub time: NaiveTime,
    /// "system" follows the device, otherwise a stable numeric offset such as "+08:00".
    pub zone: String,
}
impl Calendar {
    pub fn next(&self, after: DateTime<Utc>) -> Result<Option<i64>> {
        if self.zone == "system" {
            return self.next_in(after, Local);
        }
        let offset: FixedOffset = self
            .zone
            .parse()
            .map_err(|_| Error::Validation("请选择有效时区".into()))?;
        self.next_in(after, offset)
    }
    fn next_in<T: TimeZone>(&self, after: DateTime<Utc>, tz: T) -> Result<Option<i64>> {
        let mut day = self.date.max(after.with_timezone(&tz).date_naive());
        // A weekly occurrence can skip a local clock gap. Search through the following week.
        for _ in 0..16 {
            if self.repeat == Repeat::Once && day != self.date {
                return Ok(None);
            }
            let matches = match self.repeat {
                Repeat::Once | Repeat::Daily => true,
                Repeat::Weekdays => !matches!(day.weekday(), Weekday::Sat | Weekday::Sun),
                Repeat::Weekly => day.weekday() == self.date.weekday(),
            };
            if matches {
                if let Some(at) = tz.from_local_datetime(&day.and_time(self.time)).earliest() {
                    if at.timestamp() > after.timestamp() {
                        return Ok(Some(at.timestamp()));
                    }
                }
            }
            let Some(next) = day.succ_opt() else { break };
            day = next;
        }
        Ok(None)
    }
}
