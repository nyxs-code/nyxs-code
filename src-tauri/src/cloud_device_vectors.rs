// Sealed by the server's own code (`seal` in server-rs/src/cloud/devices.rs, hpke 0.15.3) for key
// pairs made for this test.

struct Vector {
    private: &'static str,
    public: &'static str,
    device: &'static str,
    what: What,
    sealed: &'static str,
    plain: &'static str,
}

const VECTORS: &[Vector] = &[
    Vector {
        private: "MHAHayiftSpWSxfwwCQlv2RAAhDPQPiVn16eA6dwjlw=",
        public: "V1/b1UDAQyQIFuPv8XapPnsErSUWRfGzfXxMh1eQkTU=",
        device: "3f0c7a52-9d1e-4b86-8a45-0c9be1d2f7aa",
        what: What::Grant,
        sealed: "PAO3X3SKR0YjBnVGV5i0esbbY/SUT6H46JChIqmn5hhoEwXVOp0n0OHfnM8d6XbieBOmameuyTmBkezbwGpjHJ2G+/Z/T4+nJODq6wUvGorJB5xQvHZFU/zddMcZdLbuYsGnIm2dcX+KCeEQtQ==",
        plain: r#"eyJhbGciOiJIUzI1NiJ9.eyJ0IjoiY2xvdWQtZGV2aWNlIn0.c2lnbmF0dXJl"#,
    },
    Vector {
        private: "+ARP+mqZBnia1bH6EHcQ4fHgIzDiw+3w8Nfizz49Cnc=",
        public: "Rnik2m6HrdG1pQrDQJFMvbBTOj1dLlpVKt+x5ielcDI=",
        device: "b81e2c4d-55f0-4c3a-9e67-7d20a1c4e9f3",
        what: What::Secrets,
        sealed: "FqaeNMZNWSO6u5QTOnPfZRAi8xHccmm7Wuiauov6SlZ05M28KxFV1IBouRStzfVDt4vZOlFWtzdjSS7rRHg2d4S7TCm4AaLtdP5UCTpyHW/E6fNQ2nS6xyW+4ygCABDQDTbYRCHUwP34w3tCucMxlXpZKa3On1GHDRtWqB/VU9qVPhfTw4hjs+klfuat6LTsT2XK0851SZhZMc67j8v03dSTWp8wRV2Xprq3cAzvDZV+pK0jPjxs6CN8orGmVZHgfu8YkxB3SxMgpjJv+2FPmOuQwaXbEiICaw8MOuzm3gTm7YtTfg==",
        plain: r#"{"items":[{"key":"ANTHROPIC_API_KEY","value":"sk-ant-ñandú-🔑","updatedAt":"2026-12-17T10:20:30.123Z"}],"deleted":[{"key":"XAI_API_KEY","deletedAt":"2026-12-17T10:21:00.000Z"}]}"#,
    },
    Vector {
        private: "gGcIFcV3nOvl7xjbK8I7LsFssD97V5eCTp4XDbTaDHE=",
        public: "8osjiVw0yXUincm1UuqKNBSaovwoZVpLJs3Ba/wumRk=",
        device: "b81e2c4d-55f0-4c3a-9e67-7d20a1c4e9f3",
        what: What::Secrets,
        sealed: "kM55hzRlsgbnF9TgDqP1TBPIGoV0C6CWKd9vDBWVvnSWFbSozba10Z6nsW59OqTH611/PQmJszEEIQSOpwJIeXg8iTDY4eB2oA==",
        plain: r#"{"items":[],"deleted":[]}"#,
    },
];
