# Security and responsible reporting

GENESIS v0.1.1-alpha is a controlled experimental testnet reader. It has not undergone an independent security audit. Do not use it for funds or financial commitments.

Report suspected vulnerabilities privately to the repository maintainer. Include the affected version, reproduction steps using synthetic data, expected and actual behavior, and relevant redacted logs. Do not publish exploit details or attack the live endpoint without explicit authorization.

Never attach wallet secrets, SSH credentials, peer private keys, TLS private keys, or production state directories. The frozen genesis public key and pinned peer public certificate are intentionally public cryptographic material; the bootstrap address is operational information and should be reviewed before public distribution.

Do not assume a passing unit test establishes consensus security. Mainnet deployment, unrestricted networking, certificate rotation, fork handling and scalability require separate review.
