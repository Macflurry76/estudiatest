from typing import Any, Dict, List, Optional
from pydantic import BaseModel, Field


class SubjectCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=160)
    description: str = Field(default="", max_length=1000)
    color: str = Field(default="#1E4D7B", max_length=20)


class SubjectUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=160)
    description: Optional[str] = Field(default=None, max_length=1000)
    color: Optional[str] = Field(default=None, max_length=20)


class TopicCreate(BaseModel):
    name: str = Field(..., min_length=1, max_length=200)
    description: str = Field(default="", max_length=1000)
    sort_order: Optional[int] = None


class TopicUpdate(BaseModel):
    name: Optional[str] = Field(default=None, min_length=1, max_length=200)
    description: Optional[str] = Field(default=None, max_length=1000)
    sort_order: Optional[int] = None


class QuestionOption(BaseModel):
    key: str = Field(..., min_length=1, max_length=4)
    text: str = Field(..., min_length=1)


class QuestionCreate(BaseModel):
    question_text: str = Field(..., min_length=1)
    options: List[QuestionOption] = Field(..., min_length=2)
    correct_key: str = Field(..., min_length=1, max_length=4)
    explanation: str = Field(default="")
    user_note: str = Field(default="")
    is_flagged: bool = False


class QuestionUpdate(BaseModel):
    question_text: Optional[str] = Field(default=None, min_length=1)
    options: Optional[List[QuestionOption]] = None
    correct_key: Optional[str] = Field(default=None, min_length=1, max_length=4)
    explanation: Optional[str] = None
    user_note: Optional[str] = None
    is_flagged: Optional[bool] = None
    topic_id: Optional[int] = None


class BulkImportRequest(BaseModel):
    topic_id: int
    questions: List[QuestionCreate]
    source_doc_id: Optional[int] = None
    skip_duplicates: bool = True


class SessionCreateRequest(BaseModel):
    subject_id: int
    mode: str = Field(
        default="topic",
        description="topic | custom_topics | documents | mixed | mistakes | flagged | unseen",
    )
    topic_ids: List[int] = Field(default_factory=list)
    doc_ids: List[int] = Field(default_factory=list)
    question_count: int = Field(default=25, ge=1, le=2000)
    selection_strategy: str = Field(
        default="smart",
        description="smart | random | mistakes_first | unseen_first | sequential",
    )
    repeat_wrong: bool = True
    repeat_delay: int = Field(default=3, ge=1, le=20)
    repeat_until_correct: bool = True
    penalty: float = Field(default=0.0, ge=0.0, le=1.0)
    shuffle_options: bool = False
    exam_mode: bool = False
    timer_minutes: int = Field(default=0, ge=0, le=600)
    allow_cycle_if_fewer: bool = False
    title: Optional[str] = None


class SessionAnswerRequest(BaseModel):
    selected_key: Optional[str] = None  # None means left blank
    elapsed_seconds: Optional[int] = None


class SessionUpdateProgressRequest(BaseModel):
    elapsed_seconds: Optional[int] = None
    status: Optional[str] = None


class SettingsUpdateRequest(BaseModel):
    ai_provider: Optional[str] = None
    ai_api_key: Optional[str] = None
    ai_model: Optional[str] = None
    ai_base_url: Optional[str] = None
    default_repeat_wrong: Optional[bool] = None
    default_repeat_delay: Optional[int] = Field(default=None, ge=1, le=20)
    default_repeat_until_correct: Optional[bool] = None
    default_penalty: Optional[float] = Field(default=None, ge=0.0, le=1.0)
    default_shuffle_options: Optional[bool] = None
    theme: Optional[str] = None


class SubjectImportPayload(BaseModel):
    name: str
    description: str = ""
    color: str = "#1E4D7B"
    topics: List[Dict[str, Any]] = Field(default_factory=list)
