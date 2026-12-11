from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings


class Settings(BaseSettings):
    app_name: str = "repuestos-a-tiempo-ia"
    database_url: str = "sqlite:///./backend_py.db"
    data_dir: str = "../data"
    auth_enabled: bool = False
    jwt_secret: str = "dev-secret-cambiar-en-produccion"
    jwt_algorithm: str = "HS256"
    jwt_expire_minutes: int = 480
    admin_username: str = "admin"
    admin_password: str = "admin123"
    prefect_api_url: str = ""
    mlflow_tracking_uri: str = ""
    model_version: str = "latest"
    log_level: str = "INFO"

    class Config:
        env_file = ".env"
        extra = "ignore"

    @property
    def data_path(self) -> Path:
        p = Path(self.data_dir)
        if not p.is_absolute():
            # relativo a backend-py/ (cwd habitual) o a la raíz del repo
            cand = (Path.cwd() / p).resolve()
            if cand.exists():
                return cand
            return (Path(__file__).resolve().parents[2] / self.data_dir).resolve()
        return p


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
ROLES = ("bodega", "mantenimiento", "planificador", "admin")
