//! Return YouTube Dislike (`returnyoutubedislikeapi.com/votes`):
//! community dislike estimates. Opt-in only — the frontend
//! setting decides when to call this. API docs:
//! https://github.com/Anarios/return-youtube-dislike
//! (`GET /votes?videoId=<id>` -> `{likes, dislikes, ...}`,
//! 404 for an unknown id).

use serde::Serialize;
use serde_json::Value;

use crate::youtube::error::YtError;

const API: &str = "https://returnyoutubedislikeapi.com/votes";

#[derive(Serialize, Clone, Debug, Default, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DislikeVotes {
    pub video_id: String,
    pub likes: Option<u64>,
    pub dislikes: Option<u64>,
}

pub fn parse_votes(body: &Value, video_id: &str) -> DislikeVotes {
    DislikeVotes {
        video_id: video_id.to_owned(),
        likes: body.get("likes").and_then(Value::as_u64),
        dislikes: body.get("dislikes").and_then(Value::as_u64),
    }
}

pub async fn votes(http: &reqwest::Client, video_id: &str) -> Result<DislikeVotes, YtError> {
    let video_id = video_id.trim();
    if video_id.is_empty()
        || !video_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')
    {
        return Err(YtError::Other("bad video id".into()));
    }
    let url = url::Url::parse_with_params(API, [("videoId", video_id)])
        .map_err(|e| YtError::Other(format!("ryd url: {e}")))?;
    let resp = http.get(url).send().await?;
    if resp.status() == reqwest::StatusCode::NOT_FOUND {
        return Ok(DislikeVotes {
            video_id: video_id.to_owned(),
            ..Default::default()
        });
    }
    if !resp.status().is_success() {
        return Err(YtError::Http(resp.status().as_u16(), "ryd votes".into()));
    }
    let body: Value = resp
        .json()
        .await
        .map_err(|e| YtError::Parse(format!("ryd: {e}")))?;
    Ok(parse_votes(&body, video_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn parses_votes() {
        let v = parse_votes(
            &json!({"likes": 27326, "dislikes": 498153, "rating": 1.2}),
            "kxOuG8jMIgI",
        );
        assert_eq!(v.likes, Some(27326));
        assert_eq!(v.dislikes, Some(498153));
    }

    #[test]
    fn missing_counts_stay_none() {
        let v = parse_votes(&json!({}), "x");
        assert_eq!(v.dislikes, None);
    }
}
