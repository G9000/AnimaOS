//! Job objects that bind a child's lifetime and resources to the parent.
#![allow(unsafe_code)]

use std::io;
use std::mem::size_of;
use std::os::windows::io::{AsHandle, AsRawHandle, BorrowedHandle, OwnedHandle, RawHandle};
use std::ptr::{null, null_mut};
use std::time::{Duration, Instant};

use windows_sys::Win32::Foundation::{ERROR_INVALID_PARAMETER, ERROR_MORE_DATA};
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, IsProcessInJob,
    JobObjectBasicAccountingInformation, JobObjectBasicProcessIdList,
    JobObjectExtendedLimitInformation, QueryInformationJobObject, SetInformationJobObject,
    TerminateJobObject, JOBOBJECT_BASIC_ACCOUNTING_INFORMATION,
    JOBOBJECT_EXTENDED_LIMIT_INFORMATION, JOB_OBJECT_LIMIT_ACTIVE_PROCESS,
    JOB_OBJECT_LIMIT_JOB_MEMORY, JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    JOB_OBJECT_LIMIT_PROCESS_MEMORY,
};

use crate::handle::{current_process, owned_from_creation, wait, WaitOutcome};
use crate::process::{Process, ProcessAccess};
use crate::security::SecurityDescriptor;

/// The limits a [`Job`] enforces.
///
/// Built with the setter methods, which can be chained:
///
/// ```
/// # #[cfg(windows)] {
/// use win_custody::JobLimits;
///
/// let limits = JobLimits::new()
///     .kill_on_close(true)
///     .active_processes(1)
///     .process_memory(256 * 1024 * 1024);
/// assert!(limits.kills_on_close());
/// assert_eq!(limits.active_process_limit(), Some(1));
/// # }
/// ```
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct JobLimits {
    kill_on_close: bool,
    active_processes: Option<u32>,
    process_memory: Option<usize>,
    job_memory: Option<usize>,
}

impl JobLimits {
    /// No limits at all.
    pub const fn new() -> Self {
        Self {
            kill_on_close: false,
            active_processes: None,
            process_memory: None,
            job_memory: None,
        }
    }

    /// Kill every process in the job when the last handle to the job closes,
    /// including when the owning process is killed.
    #[must_use]
    pub const fn kill_on_close(mut self, enabled: bool) -> Self {
        self.kill_on_close = enabled;
        self
    }

    /// At most `limit` processes may be active in the job at once. Assigning
    /// or creating one more fails.
    #[must_use]
    pub const fn active_processes(mut self, limit: u32) -> Self {
        self.active_processes = Some(limit);
        self
    }

    /// Each process may commit at most `bytes` of memory.
    #[must_use]
    pub const fn process_memory(mut self, bytes: usize) -> Self {
        self.process_memory = Some(bytes);
        self
    }

    /// All processes in the job together may commit at most `bytes`.
    #[must_use]
    pub const fn job_memory(mut self, bytes: usize) -> Self {
        self.job_memory = Some(bytes);
        self
    }

    /// Whether the job kills its processes when its last handle closes.
    pub const fn kills_on_close(&self) -> bool {
        self.kill_on_close
    }

    /// The active-process limit, if one is set.
    pub const fn active_process_limit(&self) -> Option<u32> {
        self.active_processes
    }

    /// The per-process commit limit in bytes, if one is set.
    pub const fn process_memory_limit(&self) -> Option<usize> {
        self.process_memory
    }

    /// The whole-job commit limit in bytes, if one is set.
    pub const fn job_memory_limit(&self) -> Option<usize> {
        self.job_memory
    }

    fn validate(&self) -> io::Result<()> {
        if self.active_processes == Some(0)
            || self.process_memory == Some(0)
            || self.job_memory == Some(0)
        {
            return Err(io::Error::new(
                io::ErrorKind::InvalidInput,
                "a zero job limit would refuse every process",
            ));
        }
        Ok(())
    }

    fn to_raw(self) -> JOBOBJECT_EXTENDED_LIMIT_INFORMATION {
        let mut raw = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        let basic = &mut raw.BasicLimitInformation;
        if self.kill_on_close {
            basic.LimitFlags |= JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
        }
        if let Some(limit) = self.active_processes {
            basic.LimitFlags |= JOB_OBJECT_LIMIT_ACTIVE_PROCESS;
            basic.ActiveProcessLimit = limit;
        }
        if let Some(bytes) = self.process_memory {
            basic.LimitFlags |= JOB_OBJECT_LIMIT_PROCESS_MEMORY;
            raw.ProcessMemoryLimit = bytes;
        }
        if let Some(bytes) = self.job_memory {
            raw.BasicLimitInformation.LimitFlags |= JOB_OBJECT_LIMIT_JOB_MEMORY;
            raw.JobMemoryLimit = bytes;
        }
        raw
    }

    fn from_raw(raw: &JOBOBJECT_EXTENDED_LIMIT_INFORMATION) -> Self {
        let flags = raw.BasicLimitInformation.LimitFlags;
        Self {
            kill_on_close: flags & JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE != 0,
            active_processes: (flags & JOB_OBJECT_LIMIT_ACTIVE_PROCESS != 0)
                .then_some(raw.BasicLimitInformation.ActiveProcessLimit),
            process_memory: (flags & JOB_OBJECT_LIMIT_PROCESS_MEMORY != 0)
                .then_some(raw.ProcessMemoryLimit),
            job_memory: (flags & JOB_OBJECT_LIMIT_JOB_MEMORY != 0).then_some(raw.JobMemoryLimit),
        }
    }
}

/// An anonymous job object whose limits are in force before the first
/// process can join it.
#[derive(Debug)]
pub struct Job(OwnedHandle);

/// Cumulative assignments and current associations for one exact Job.
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub struct JobProcessCounts {
    /// Assignments over the Job's entire lifetime, including terminated members
    /// and assignments rejected because of a limit violation.
    pub total: u32,
    /// Processes currently associated. Zero alone does not prove every process
    /// handle has signaled or its resources have retired.
    pub active: u32,
}

impl Job {
    /// Creates a job with `limits` and the creator's default security.
    pub fn create(limits: &JobLimits) -> io::Result<Self> {
        Self::create_inner(limits, None)
    }

    /// Creates a job with `limits`, protected by `descriptor`.
    pub fn create_with_security(
        limits: &JobLimits,
        descriptor: &SecurityDescriptor,
    ) -> io::Result<Self> {
        Self::create_inner(limits, Some(descriptor))
    }

    fn create_inner(
        limits: &JobLimits,
        descriptor: Option<&SecurityDescriptor>,
    ) -> io::Result<Self> {
        limits.validate()?;
        let attributes = descriptor.map(|descriptor| descriptor.attributes(false));
        let attributes_pointer = attributes
            .as_ref()
            .map_or(null(), |attributes| attributes.as_ptr());
        // SAFETY: the attribute block, when present, and the descriptor it
        // points at outlive the call; no name is passed.
        let handle = unsafe { CreateJobObjectW(attributes_pointer, null()) };
        let job = Self(owned_from_creation(handle)?);
        job.set_limits(limits)?;
        Ok(job)
    }

    fn set_limits(&self, limits: &JobLimits) -> io::Result<()> {
        let raw = limits.to_raw();
        // SAFETY: the job handle is live; the buffer pointer and length
        // describe exactly the local limit structure.
        let set = unsafe {
            SetInformationJobObject(
                self.raw(),
                JobObjectExtendedLimitInformation,
                (&raw as *const JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
            )
        };
        if set == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Assigns `process` to the job. The handle needs `PROCESS_SET_QUOTA`
    /// and `PROCESS_TERMINATE`, which a process this one created has.
    pub fn assign(&self, process: &impl AsHandle) -> io::Result<()> {
        let process = process.as_handle().as_raw_handle();
        // SAFETY: both handles are live for the call.
        if unsafe { AssignProcessToJobObject(self.raw(), process) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Puts the calling process in the job and keeps the job handle open for
    /// the rest of its life. With [`JobLimits::kill_on_close`], every
    /// descendant then dies with this process, however it ends.
    pub fn assign_current_process(self) -> io::Result<()> {
        // SAFETY: the job handle is live; GetCurrentProcess returns a valid
        // pseudo-handle that does not need to be closed.
        if unsafe { AssignProcessToJobObject(self.raw(), current_process()) } == 0 {
            return Err(io::Error::last_os_error());
        }
        // The handle must outlive every process in the job, and this process
        // is one of them, so it is deliberately never closed.
        std::mem::forget(self);
        Ok(())
    }

    /// Terminates every process in the job with `exit_code`.
    pub fn terminate(&self, exit_code: u32) -> io::Result<()> {
        // SAFETY: the handle is live; the call takes no pointers.
        if unsafe { TerminateJobObject(self.raw(), exit_code) } == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(())
    }

    /// Terminates every process in the job and waits until each one has fully
    /// ended. Returns whether that happened within `timeout`.
    ///
    /// [`terminate`](Self::terminate) returns before its processes have
    /// finished, and the active count can reach zero while one is still
    /// completing a write. This waits on the process handles instead. The job
    /// accepts no new process afterwards, and is terminated even when this
    /// fails to prove the outcome.
    pub fn retire(&self, exit_code: u32, timeout: Duration) -> io::Result<bool> {
        let deadline = Instant::now() + timeout;
        let members = self.close_to_new_members();
        self.terminate(exit_code)?;
        for member in members? {
            let remaining = deadline.saturating_duration_since(Instant::now());
            if wait(&member, Some(remaining))? == WaitOutcome::TimedOut {
                return Ok(false);
            }
        }
        // The count can trail the handles by a moment.
        while self.active_process_count()? != 0 {
            if Instant::now() >= deadline {
                return Ok(false);
            }
            std::thread::sleep(Duration::from_millis(5));
        }
        Ok(true)
    }

    /// Stops the job growing, then opens every process in it.
    fn close_to_new_members(&self) -> io::Result<Vec<Process>> {
        self.set_limits(&self.limits()?.active_processes(1))?;
        let mut members = Vec::new();
        for pid in self.all_process_ids()? {
            match Process::open(pid, ProcessAccess::QueryLimitedAndSynchronize) {
                // The ID may already name an unrelated process.
                Ok(process) if self.contains(&process)? => members.push(process),
                Ok(_) => {}
                // It has left the process table, so it is gone.
                Err(error) if error.raw_os_error() == Some(ERROR_INVALID_PARAMETER as i32) => {}
                Err(error) => return Err(error),
            }
        }
        Ok(members)
    }

    /// Every current member ID, however many there are.
    fn all_process_ids(&self) -> io::Result<Vec<u32>> {
        // Two DWORD counts fill the first eight bytes, then come the IDs.
        let header = 8 / size_of::<usize>();
        let mut capacity = 64;
        loop {
            let mut buffer = vec![0_usize; header + capacity];
            // SAFETY: the handle is live, and the pointer and length describe
            // the whole writable, pointer-aligned buffer.
            let queried = unsafe {
                QueryInformationJobObject(
                    self.raw(),
                    JobObjectBasicProcessIdList,
                    buffer.as_mut_ptr().cast(),
                    std::mem::size_of_val(buffer.as_slice()) as u32,
                    null_mut(),
                )
            };
            if queried == 0 {
                let error = io::Error::last_os_error();
                if error.raw_os_error() == Some(ERROR_MORE_DATA as i32) && capacity < 1 << 20 {
                    capacity *= 4;
                    continue;
                }
                return Err(error);
            }
            // Unused slots stay zero, which is never a member ID.
            return Ok(buffer[header..]
                .iter()
                .take_while(|pid| **pid != 0)
                .map(|pid| *pid as u32)
                .collect());
        }
    }

    /// Reads the limits back from the kernel.
    pub fn limits(&self) -> io::Result<JobLimits> {
        let mut raw = JOBOBJECT_EXTENDED_LIMIT_INFORMATION::default();
        // SAFETY: the handle is live; the buffer pointer and length describe
        // exactly the local limit structure and the returned-length pointer is
        // null, which the API permits.
        let queried = unsafe {
            QueryInformationJobObject(
                self.raw(),
                JobObjectExtendedLimitInformation,
                (&mut raw as *mut JOBOBJECT_EXTENDED_LIMIT_INFORMATION).cast(),
                size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32,
                null_mut(),
            )
        };
        if queried == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(JobLimits::from_raw(&raw))
    }

    /// Reads the number of current associations, including descendants.
    ///
    /// This is accounting evidence, not a process-handle retirement barrier.
    pub fn active_process_count(&self) -> io::Result<u32> {
        Ok(self.process_counts()?.active)
    }

    /// Reads cumulative and current process counts in one kernel observation.
    pub fn process_counts(&self) -> io::Result<JobProcessCounts> {
        let mut raw = JOBOBJECT_BASIC_ACCOUNTING_INFORMATION::default();
        // SAFETY: the live job and writable buffer cover the exact queried type.
        let queried = unsafe {
            QueryInformationJobObject(
                self.raw(),
                JobObjectBasicAccountingInformation,
                (&mut raw as *mut JOBOBJECT_BASIC_ACCOUNTING_INFORMATION).cast(),
                size_of::<JOBOBJECT_BASIC_ACCOUNTING_INFORMATION>() as u32,
                null_mut(),
            )
        };
        if queried == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(JobProcessCounts {
            total: raw.TotalProcesses,
            active: raw.ActiveProcesses,
        })
    }

    /// Reads at most 64 current member IDs, including nested Job members.
    ///
    /// This bounded snapshot is not a complete lifetime inventory. IDs can exit
    /// or be recycled before a caller opens and verifies their exact handles.
    pub fn process_ids(&self) -> io::Result<Vec<u32>> {
        #[repr(C)]
        struct ProcessIds {
            assigned: u32,
            returned: u32,
            ids: [usize; 64],
        }
        let mut raw = ProcessIds {
            assigned: 0,
            returned: 0,
            ids: [0; 64],
        };
        // SAFETY: this repr(C) buffer has the documented two DWORD fields then
        // an aligned ULONG_PTR array; the full writable allocation is supplied.
        let queried = unsafe {
            QueryInformationJobObject(
                self.raw(),
                JobObjectBasicProcessIdList,
                (&mut raw as *mut ProcessIds).cast(),
                size_of::<ProcessIds>() as u32,
                null_mut(),
            )
        };
        if queried == 0 {
            return Err(io::Error::last_os_error());
        }
        if raw.returned > 64 || raw.returned != raw.assigned {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "Job process list exceeded its bound",
            ));
        }
        raw.ids[..raw.returned as usize]
            .iter()
            .map(|pid| {
                u32::try_from(*pid)
                    .ok()
                    .filter(|pid| *pid != 0)
                    .ok_or_else(|| {
                        io::Error::new(io::ErrorKind::InvalidData, "Job process ID is invalid")
                    })
            })
            .collect()
    }

    /// Verifies that this exact process handle belongs to this exact Job.
    /// The process must carry query or limited-query access.
    pub fn contains(&self, process: &impl AsHandle) -> io::Result<bool> {
        let mut member = 0;
        // SAFETY: both handles remain live and member is a writable BOOL.
        let queried =
            unsafe { IsProcessInJob(process.as_handle().as_raw_handle(), self.raw(), &mut member) };
        if queried == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(member != 0)
    }

    fn raw(&self) -> RawHandle {
        self.0.as_raw_handle()
    }
}

impl AsHandle for Job {
    fn as_handle(&self) -> BorrowedHandle<'_> {
        self.0.as_handle()
    }
}

impl AsRawHandle for Job {
    fn as_raw_handle(&self) -> RawHandle {
        self.raw()
    }
}

impl From<Job> for OwnedHandle {
    fn from(job: Job) -> Self {
        job.0
    }
}

#[cfg(test)]
mod tests {
    use std::path::PathBuf;
    use std::time::{Duration, Instant};

    use super::{Job, JobLimits};
    use crate::Launch;

    #[test]
    fn limits_read_back_as_they_were_set() {
        let limits = JobLimits::new()
            .kill_on_close(true)
            .active_processes(1)
            .process_memory(256 * 1024 * 1024)
            .job_memory(512 * 1024 * 1024);
        let job = Job::create(&limits).unwrap();
        assert_eq!(job.limits().unwrap(), limits);
    }

    #[test]
    fn retiring_a_large_job_ends_every_member_and_admits_no_more() {
        let system = PathBuf::from(std::env::var_os("SystemRoot").unwrap()).join("System32");
        let job = Job::create(&JobLimits::new().kill_on_close(true)).unwrap();
        Launch::new(system.join("cmd.exe"))
            .args(["/d", "/c"])
            .arg("for /l %i in (1,1,70) do @start /b ping -n 60 127.0.0.1")
            .spawn_in_job(&job)
            .unwrap();
        let deadline = Instant::now() + Duration::from_secs(20);
        while job.active_process_count().unwrap() < 70 {
            assert!(Instant::now() < deadline, "the members did not start");
            std::thread::sleep(Duration::from_millis(20));
        }
        assert!(job.all_process_ids().unwrap().len() >= 70);
        let members = job.close_to_new_members().unwrap();
        assert!(job.retire(1, Duration::from_secs(20)).unwrap());
        assert!(members.iter().all(crate::handle::is_signaled));
        assert!(job.retire(1, Duration::ZERO).unwrap(), "nothing is left");
    }

    #[test]
    fn an_empty_limit_set_reads_back_empty() {
        let job = Job::create(&JobLimits::new()).unwrap();
        assert_eq!(job.limits().unwrap(), JobLimits::new());
    }

    #[test]
    fn an_empty_job_has_no_processes_and_does_not_contain_the_caller() {
        let job = Job::create(&JobLimits::new()).unwrap();
        assert_eq!(
            job.process_counts().unwrap(),
            super::JobProcessCounts {
                total: 0,
                active: 0
            }
        );
        assert!(job.process_ids().unwrap().is_empty());
        let caller =
            crate::Process::open(std::process::id(), crate::ProcessAccess::QueryLimited).unwrap();
        assert!(!job.contains(&caller).unwrap());
    }

    #[test]
    fn zero_limits_are_refused_before_the_job_exists() {
        for limits in [
            JobLimits::new().active_processes(0),
            JobLimits::new().process_memory(0),
            JobLimits::new().job_memory(0),
        ] {
            let error = Job::create(&limits).unwrap_err();
            assert_eq!(error.kind(), std::io::ErrorKind::InvalidInput);
        }
    }
}
