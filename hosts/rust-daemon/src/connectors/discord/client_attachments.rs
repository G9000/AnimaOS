//! Bounded CDN reads for incoming attachments. CDN requests never carry bot auth.
use super::*;

pub(in crate::connectors::discord) fn valid_attachment_url(
    channel: &str,
    attachment: &DiscordAttachment,
) -> Result<Url, DiscordTransportError> {
    validate_id(channel)?;
    validate_id(&attachment.id)?;
    if attachment.url.len() > 8192 || attachment.filename.len() > 1024 {
        return Err(DiscordTransportError::InvalidInput);
    }
    let url = Url::parse(&attachment.url).map_err(|_| DiscordTransportError::InvalidInput)?;
    let parts = url
        .path_segments()
        .map(|v| v.collect::<Vec<_>>())
        .unwrap_or_default();
    if url.scheme() != "https"
        || !matches!(
            url.host_str(),
            Some("cdn.discordapp.com" | "media.discordapp.net")
        )
        || url.port_or_known_default() != Some(443)
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
        || parts.len() != 4
        || parts[0] != "attachments"
        || parts[1] != channel
        || parts[2] != attachment.id
        || parts[3].is_empty()
    {
        return Err(DiscordTransportError::InvalidInput);
    }
    Ok(url)
}

impl DiscordClient {
    pub(super) async fn download_file(
        &self,
        channel: &str,
        attachment: &DiscordAttachment,
    ) -> Result<Vec<u8>, DiscordTransportError> {
        let url = valid_attachment_url(channel, attachment)?;
        let max = crate::attachments::MAX_DOCUMENT_BYTES;
        if attachment.size > max as u64 {
            return Err(DiscordTransportError::ResponseTooLarge);
        }
        // Same no-redirect, time-bounded client; only REST requests use bot credentials.
        let response = self
            .client
            .get(url)
            .send()
            .await
            .map_err(|_| DiscordTransportError::Transport)?;
        Self::download_response(response, attachment.size).await
    }

    pub(super) async fn download_response(
        response: reqwest::Response,
        expected: u64,
    ) -> Result<Vec<u8>, DiscordTransportError> {
        let max = crate::attachments::MAX_DOCUMENT_BYTES;
        if matches!(response.status().as_u16(), 404 | 410) {
            return Err(DiscordTransportError::HttpStatus {
                status: response.status().as_u16(),
            });
        }
        if !response.status().is_success() {
            return Err(DiscordTransportError::Transport);
        }
        if response
            .content_length()
            .is_some_and(|v| v > expected || v > max as u64)
        {
            return Err(DiscordTransportError::ResponseTooLarge);
        }
        let mut bytes = Vec::new();
        let mut stream = response.bytes_stream();
        while let Some(part) = stream.next().await {
            let part = part.map_err(|_| DiscordTransportError::Transport)?;
            if bytes.len().saturating_add(part.len()) > max
                || bytes.len().saturating_add(part.len()) as u64 > expected
            {
                return Err(DiscordTransportError::ResponseTooLarge);
            }
            bytes.extend_from_slice(&part);
        }
        if bytes.len() as u64 != expected {
            return Err(DiscordTransportError::InvalidResponse);
        }
        Ok(bytes)
    }
}
