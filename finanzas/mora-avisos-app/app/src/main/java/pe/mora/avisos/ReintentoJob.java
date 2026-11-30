package pe.mora.avisos;

import android.app.job.JobParameters;
import android.app.job.JobService;

/** Cuando vuelve el internet, manda lo que quedó en la cola. */
public class ReintentoJob extends JobService {
    @Override
    public boolean onStartJob(JobParameters params) {
        new Thread(() -> {
            boolean quedo = Enviador.enviarAhora(getApplicationContext());
            jobFinished(params, quedo);
        }).start();
        return true;
    }

    @Override
    public boolean onStopJob(JobParameters params) {
        return true;
    }
}
